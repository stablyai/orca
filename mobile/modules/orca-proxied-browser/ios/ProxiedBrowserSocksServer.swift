import Foundation
import Network

/// What the server tells JS; JS answers through the server's accept/write/end/close.
protocol ProxiedBrowserSocksServerDelegate: AnyObject {
  func socksOpen(proxy: String, connection: Int, host: String, port: Int)
  func socksData(connection: Int, data: Data)
  func socksEnd(connection: Int)
  func socksClosed(connection: Int)
  // The web view took this many bytes of a proxyWrite.
  func socksWritten(connection: Int, bytes: Int)
}

/// A loopback SOCKS5 listener for one host's web views. A per-launch credential keeps other apps out.
final class ProxiedBrowserSocksServer {
  // Matches the tunnel's stream cap (MAX_STREAMS in mobile-browser-tunnel-client.ts): more could never open upstream.
  static let maxConnections = 128
  // Connections still before CONNECT. Another app on the phone can reach a loopback port; past this many, one stalled
  // for over 500 ms is dropped for the newcomer, else the newcomer is refused. Page handshakes take milliseconds.
  static let maxHandshaking = 32

  let proxyKey: String
  let username = ProxiedBrowserSocksServer.randomToken()
  let password = ProxiedBrowserSocksServer.randomToken()
  private(set) var port: UInt16 = 0

  private let queue: DispatchQueue
  private var listener: NWListener?
  private var connections: [Int: ProxiedBrowserSocksConnection] = [:]
  private let nextConnectionId: () -> Int
  weak var delegate: ProxiedBrowserSocksServerDelegate?
  // Called once when the listener stops for any reason, so the registry drops this server.
  var onStopped: (() -> Void)?
  private var stopped = false

  init(proxyKey: String, queue: DispatchQueue, nextConnectionId: @escaping () -> Int) {
    self.proxyKey = proxyKey
    self.queue = queue
    self.nextConnectionId = nextConnectionId
  }

  func start(completion: @escaping (Result<UInt16, Error>) -> Void) {
    do {
      let parameters = NWParameters.tcp
      parameters.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
      let listener = try NWListener(using: parameters)
      self.listener = listener
      var settled = false
      listener.stateUpdateHandler = { [weak self] state in
        guard let self else { return }
        switch state {
        case .ready:
          self.port = listener.port?.rawValue ?? 0
          if !settled {
            settled = true
            completion(.success(self.port))
          }
        case .failed(let error):
          self.stop()
          if !settled {
            settled = true
            completion(.failure(error))
          }
        case .cancelled:
          self.stop()
          if !settled {
            settled = true
            completion(.failure(CancellationError()))
          }
        default:
          break
        }
      }
      listener.newConnectionHandler = { [weak self] connection in
        self?.adopt(connection)
      }
      listener.start(queue: queue)
    } catch {
      completion(.failure(error))
    }
  }

  func stop() {
    guard !stopped else { return }
    stopped = true
    port = 0
    listener?.cancel()
    listener = nil
    for connection in connections.values {
      connection.close()
    }
    connections.removeAll()
    onStopped?()
    onStopped = nil
  }

  func connection(_ id: Int) -> ProxiedBrowserSocksConnection? {
    connections[id]
  }

  private func adopt(_ nwConnection: NWConnection) {
    // A handshake stalled past half a second gives way, so clients without the credential cannot hold slots;
    // a newcomer never displaces one that may still be a page finishing its handshake.
    let handshaking = connections.filter { $0.value.handshaking }
    if handshaking.count >= Self.maxHandshaking || connections.count >= Self.maxConnections {
      let stalledBefore = DispatchTime.now().uptimeNanoseconds - 500_000_000
      if let oldest = handshaking.filter({ $0.value.startedAt < stalledBefore }).keys.min(),
        let stalled = connections.removeValue(forKey: oldest)
      {
        stalled.close()
      }
    }
    guard connections.count < Self.maxConnections, connections.values.filter(\.handshaking).count < Self.maxHandshaking
    else {
      nwConnection.cancel()
      return
    }
    let id = nextConnectionId()
    let connection = ProxiedBrowserSocksConnection(
      id: id,
      connection: nwConnection,
      queue: queue,
      handshake: ProxiedBrowserSocksRequest(
        username: Data(username.utf8), password: Data(password.utf8))
    )
    connection.onConnect = { [weak self] host, port in
      guard let self else { return }
      self.delegate?.socksOpen(proxy: self.proxyKey, connection: id, host: host, port: port)
    }
    connection.onData = { [weak self] data in self?.delegate?.socksData(connection: id, data: data) }
    connection.onEnd = { [weak self] in self?.delegate?.socksEnd(connection: id) }
    connection.onWritten = { [weak self] bytes in
      self?.delegate?.socksWritten(connection: id, bytes: bytes)
    }
    connection.onClosed = { [weak self] in
      guard let self, self.connections.removeValue(forKey: id) != nil else { return }
      self.delegate?.socksClosed(connection: id)
    }
    connections[id] = connection
    connection.start()
  }

  private static func randomToken() -> String {
    var bytes = [UInt8](repeating: 0, count: 24)
    let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    precondition(status == errSecSuccess, "no system randomness for the proxy credential")
    return bytes.map { String(format: "%02x", $0) }.joined()
  }
}

/// One web view connection: the SOCKS handshake, then raw bytes both ways.
final class ProxiedBrowserSocksConnection {
  // A SOCKS5 greeting, login and CONNECT fit in about 1 KiB; the rest covers a TLS hello sent before the host answers.
  static let maxPendingBytes = 64 * 1024
  // Loopback handshakes finish in milliseconds; a client that stalls before CONNECT is dropped.
  static let handshakeTimeout: DispatchTimeInterval = .seconds(5)
  // Page bytes handed to JavaScript that it has not taken yet. Reading stops here, so a busy JavaScript thread slows a
  // large upload instead of queueing it all in memory.
  static let maxUntakenBytes = 1024 * 1024
  // A finished response waits this long without progress for the page to read it, then the connection is dropped.
  static let drainStallTimeout: DispatchTimeInterval = .seconds(60)

  let id: Int
  private let connection: NWConnection
  private let queue: DispatchQueue
  private var handshake: ProxiedBrowserSocksRequest
  private var buffer = Data()
  private var tunneling = false
  private var closed = false
  private var paused = false
  private var receiving = false
  private var connectRequested = false
  private var untakenBytes = 0
  private var unsentBytes = 0
  private var pageEnded = false
  private var endSent = false
  private var draining = false
  var handshaking: Bool { !connectRequested && !closed }
  let startedAt = DispatchTime.now().uptimeNanoseconds

  var onConnect: ((String, Int) -> Void)?
  var onData: ((Data) -> Void)?
  var onEnd: (() -> Void)?
  var onClosed: (() -> Void)?
  var onWritten: ((Int) -> Void)?

  init(id: Int, connection: NWConnection, queue: DispatchQueue, handshake: ProxiedBrowserSocksRequest) {
    self.id = id
    self.connection = connection
    self.queue = queue
    self.handshake = handshake
  }

  func start() {
    connection.stateUpdateHandler = { [weak self] state in
      switch state {
      case .failed, .cancelled:
        self?.finish()
      default:
        break
      }
    }
    connection.start(queue: queue)
    queue.asyncAfter(deadline: .now() + Self.handshakeTimeout) { [weak self] in
      guard let self, !self.connectRequested, !self.closed else { return }
      self.close()
    }
    receive()
  }

  /// The host reached the destination; page bytes flow from here on.
  func accept() {
    guard !closed, !tunneling else { return }
    tunneling = true
    send(ProxiedBrowserSocksRequest.successReply)
    if !buffer.isEmpty {
      let early = buffer
      buffer.removeAll()
      deliver(early)
    }
  }

  func reject() {
    guard !closed else { return }
    connection.send(
      content: ProxiedBrowserSocksRequest.failureReply(5),
      completion: .contentProcessed { [weak self] _ in self?.close() })
  }

  func write(_ data: Data) {
    guard !closed, tunneling else { return }
    let count = data.count
    unsentBytes += count
    connection.send(
      content: data,
      completion: .contentProcessed { [weak self] error in
        guard let self else { return }
        self.unsentBytes -= count
        if error != nil {
          self.close()
          return
        }
        self.onWritten?(count)
        self.closeIfDrained()
      })
  }

  /// JavaScript took this many bytes of page data.
  func took(_ bytes: Int) {
    untakenBytes = max(0, untakenBytes - bytes)
    receiveIfReady()
  }

  func pause() {
    paused = true
  }

  func resume() {
    guard paused else { return }
    paused = false
    receiveIfReady()
  }

  /// The destination finished sending; tell the web view with a FIN.
  func end() {
    guard !closed, !endSent else { return }
    endSent = true
    connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .idempotent)
  }

  /// The destination closed after a complete response. Cancelling now would drop what the web view has not read yet, so
  /// the connection closes once those bytes are out.
  func finishWrites() {
    guard !closed, !draining else { return }
    draining = true
    end()
    closeIfDrained()
    dropIfDrainStalls(from: unsentBytes)
  }

  private func closeIfDrained() {
    if draining && unsentBytes == 0 {
      close()
    }
  }

  private func dropIfDrainStalls(from remaining: Int) {
    guard !closed else { return }
    queue.asyncAfter(deadline: .now() + Self.drainStallTimeout) { [weak self] in
      guard let self, !self.closed else { return }
      if self.unsentBytes == remaining {
        self.close()
      } else {
        self.dropIfDrainStalls(from: self.unsentBytes)
      }
    }
  }

  func close() {
    guard !closed else { return }
    connection.cancel()
    finish()
  }

  private func send(_ data: Data) {
    connection.send(
      content: data,
      completion: .contentProcessed { [weak self] error in
        if error != nil {
          self?.close()
        }
      })
  }

  private func receiveIfReady() {
    if !receiving && !closed && !paused && !pageEnded && untakenBytes < Self.maxUntakenBytes {
      receive()
    }
  }

  private func deliver(_ data: Data) {
    // Once the destination has closed, nothing takes page bytes any more.
    guard !draining else { return }
    untakenBytes += data.count
    onData?(data)
  }

  private func receive() {
    receiving = true
    connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) {
      [weak self] data, _, isComplete, error in
      guard let self, !self.closed else { return }
      self.receiving = false
      if let data, !data.isEmpty {
        self.handle(data)
      }
      if isComplete {
        self.pageEnded = true
        if self.tunneling {
          self.onEnd?()
        } else {
          self.close()
        }
        return
      }
      if error != nil {
        self.close()
        return
      }
      self.receiveIfReady()
    }
  }

  private func handle(_ data: Data) {
    if tunneling {
      deliver(data)
      return
    }
    buffer.append(data)
    guard buffer.count <= Self.maxPendingBytes else {
      close()
      return
    }
    // Bytes sent after CONNECT (a TLS hello while the host dials) are payload, not a second request.
    if connectRequested { return }
    while !tunneling && !closed {
      let (step, consumed) = handshake.advance(buffer)
      buffer.removeFirst(consumed)
      switch step {
      case .needMore:
        return
      case .reply(let reply):
        send(reply)
      case .connect(let host, let port):
        connectRequested = true
        onConnect?(host, port)
        return
      case .fail(let reply):
        if let reply {
          connection.send(content: reply, completion: .contentProcessed { [weak self] _ in self?.close() })
        } else {
          close()
        }
        return
      }
    }
  }

  private func finish() {
    guard !closed else { return }
    closed = true
    onClosed?()
  }
}
