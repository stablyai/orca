import AVFoundation
import UIKit
import WebRTC

final class LiveVoicePeer: NSObject, RTCPeerConnectionDelegate, RTCDataChannelDelegate,
  RTCAudioSessionDelegate {
  private static let factory: RTCPeerConnectionFactory = {
    RTCInitializeSSL()
    return RTCPeerConnectionFactory()
  }()
  private let audio = RTCAudioSession.sharedInstance()
  private let status: (String, String) -> Void
  private var peer: RTCPeerConnection?
  private var channel: RTCDataChannel?
  private var microphone: RTCAudioTrack?
  private var offerCallback: ((String?) -> Void)?
  private var offerTimer: DispatchWorkItem?
  private var connectionTimer: DispatchWorkItem?
  private var recoveryTimer: DispatchWorkItem?
  private var model = LiveVoiceModel()
  private(set) var live = false

  init(status: @escaping (String, String) -> Void) {
    self.status = status
    super.init()
  }

  func prepare(_ completion: @escaping (String?) -> Void) {
    offerCallback = completion
    // A disabled track alone cannot stop iOS from initializing the shared playout and capture unit.
    audio.useManualAudio = true
    audio.isAudioEnabled = false
    audio.add(self)

    let configuration = RTCConfiguration()
    configuration.sdpSemantics = .unifiedPlan
    let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
    let factory = Self.factory
    guard let peer = factory.peerConnection(with: configuration, constraints: constraints, delegate: self) else {
      return fail("connect")
    }
    self.peer = peer
    let microphone = factory.audioTrack(with: factory.audioSource(with: constraints), trackId: "microphone")
    microphone.isEnabled = false
    self.microphone = microphone
    guard peer.add(microphone, streamIds: ["orca-voice"]) != nil,
          let channel = peer.dataChannel(forLabel: "oai-events", configuration: RTCDataChannelConfiguration())
    else { return fail("connect") }
    self.channel = channel
    channel.delegate = self

    peer.offer(for: constraints) { [weak self, weak peer] offer, error in
      DispatchQueue.main.async {
        guard let self, let peer, self.peer === peer else { return }
        guard error == nil, let offer else { return self.fail("connect") }
        peer.setLocalDescription(offer) { [self] error in
          DispatchQueue.main.async {
            guard self.peer === peer else { return }
            guard error == nil else { return self.fail("connect") }
            if peer.iceGatheringState == .complete {
              return self.finishOffer()
            }
            let timer = DispatchWorkItem { [weak self] in self?.finishOffer() }
            self.offerTimer = timer
            DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: timer)
          }
        }
      }
    }
  }

  private func finishOffer() {
    guard let sdp = peer?.localDescription?.sdp, let callback = offerCallback else { return }
    offerCallback = nil
    offerTimer?.cancel()
    callback(sdp)
  }

  func answer(_ sdp: String) {
    guard let peer else { return }
    let timer = DispatchWorkItem { [weak self] in self?.fail("connect") }
    connectionTimer = timer
    DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: timer)
    peer.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: sdp)) { [weak self] error in
      guard error != nil else { return }
      DispatchQueue.main.async { self?.fail("connect") }
    }
  }

  private func startAudioIfReady() {
    recoveryTimer?.cancel()
    recoveryTimer = nil
    guard !model.blocked, !live, peer?.connectionState == .connected else { return }
    guard UIApplication.shared.applicationState != .background else { return fail("interrupted", "app-in-background") }
    connectionTimer?.cancel()
    live = true
    microphone?.isEnabled = true
    audio.isAudioEnabled = true
    // Auto-lock would background the app and end a hands-free call.
    UIApplication.shared.isIdleTimerDisabled = true
    status("live", "live")
  }

  func setSpeaker(_ enabled: Bool) throws {
    guard live else { return }
    audio.lockForConfiguration()
    defer { audio.unlockForConfiguration() }
    try audio.overrideOutputAudioPort(enabled ? .speaker : .none)
  }

  private func fail(_ reason: String, _ detail: String? = nil) {
    status(reason, detail ?? reason)
  }

  func stop() {
    microphone?.isEnabled = false
    audio.isAudioEnabled = false
    audio.remove(self)
    if live { UIApplication.shared.isIdleTimerDisabled = false }
    live = false
    model.stop()
    offerTimer?.cancel()
    connectionTimer?.cancel()
    recoveryTimer?.cancel()
    let callback = offerCallback
    offerCallback = nil
    channel?.delegate = nil
    channel?.close()
    channel = nil
    peer?.delegate = nil
    peer?.close()
    peer = nil
    microphone = nil
    callback?(nil)
  }

  func audioSessionDidBeginInterruption(_ session: RTCAudioSession) {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.peer != nil else { return }
      self.fail("interrupted", "audio-taken-by-another-app")
    }
  }

  func audioSession(_ session: RTCAudioSession, audioUnitStartFailedWithError error: Error) {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.live else { return }
      self.fail("audio")
    }
  }

  func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
    guard !buffer.isBinary else { return }
    let data = buffer.data
    DispatchQueue.main.async { [weak self] in
      guard let self, self.channel === dataChannel else { return }
      self.model.receive(data)
      if self.model.blocked { self.fail("wrongModel") }
    }
  }

  func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
    guard dataChannel.readyState == .closed else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self, self.channel === dataChannel else { return }
      self.fail("disconnected", "voice-service-hung-up")
    }
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange state: RTCPeerConnectionState) {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.peer === peerConnection else { return }
      switch state {
      case .connected: self.startAudioIfReady()
      case .disconnected:
        // WebRTC often recovers from a short network drop by itself.
        guard self.recoveryTimer == nil else { return }
        let timer = DispatchWorkItem { [weak self] in self?.fail("disconnected", "network-lost-15s") }
        self.recoveryTimer = timer
        DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: timer)
      case .failed: self.fail("disconnected", "network-failed")
      case .closed: self.fail("disconnected", "connection-closed")
      default: break
      }
    }
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange state: RTCIceGatheringState) {
    guard state == .complete else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self, self.peer === peerConnection else { return }
      self.finishOffer()
    }
  }

  func peerConnection(_ peerConnection: RTCPeerConnection, didChange state: RTCSignalingState) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
  func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didChange state: RTCIceConnectionState) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
  func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}
}
