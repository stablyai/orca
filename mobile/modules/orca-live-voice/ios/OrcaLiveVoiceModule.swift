import AVFoundation
import ExpoModulesCore
import UIKit

public final class OrcaLiveVoiceModule: Module {
  private var camera: VoiceCamera?
  private var capturing = false
  private var preview: VoicePreview?
  private var previewRequest = 0
  private var previewError: String?
  private var snapCount = 0
  private var unsent: (seq: Int, jpeg: String)?
  private var callId: String?
  private var call: LiveVoicePeer?
  private var backgroundObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("OrcaLiveVoice")
    Events("onCallStatus")

    OnCreate { [self] in
      self.backgroundObserver = NotificationCenter.default.addObserver(
        forName: UIApplication.didEnterBackgroundNotification,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        guard let self, let callId = self.callId else { return }
        self.publish(callId, "interrupted", "app-backgrounded-or-screen-locked")
      }
    }

    OnDestroy {
      if let observer = self.backgroundObserver {
        NotificationCenter.default.removeObserver(observer)
      }
      DispatchQueue.main.async { [self] in
        if let id = self.callId { self.stop(id) }
      }
    }

    AsyncFunction("prepare") { [self] (id: String, promise: Promise) in
      guard self.callId == nil, UIApplication.shared.applicationState != .background else {
        return promise.resolve(nil)
      }
      self.callId = id
      self.askForMicrophone { [weak self] granted in
        DispatchQueue.main.async {
          guard let self, self.callId == id else { return promise.resolve(nil) }
          guard granted else {
            self.publish(id, "microphoneDenied")
            return promise.resolve(nil)
          }
          let call = LiveVoicePeer { [weak self] state, detail in self?.publish(id, state, detail) }
          self.call = call
          call.prepare { promise.resolve($0) }
        }
      }
    }.runOnQueue(.main)

    AsyncFunction("answer") { (id: String, sdp: String) in
      guard self.callId == id else { return }
      self.call?.answer(sdp)
    }.runOnQueue(.main)

    Constant("supportsFrame") { true }
    Constant("supportsPreview") { true }

    AsyncFunction("openPreview") {
      (id: String, snap: String, flip: String, close: String, move: String, promise: Promise) in
      guard self.callId == id, self.call?.live == true, !self.capturing,
        UIApplication.shared.applicationState == .active
      else { return promise.resolve(["open": false]) }
      if self.preview != nil { return promise.resolve(["open": true]) }
      self.previewError = nil
      self.unsent = nil
      self.previewRequest += 1
      let request = self.previewRequest
      AVCaptureDevice.requestAccess(for: .video) { granted in
        DispatchQueue.main.async {
          guard self.callId == id, self.call?.live == true, self.previewRequest == request,
            !self.capturing, self.preview == nil
          else { return promise.resolve(["open": self.preview != nil]) }
          guard granted else { return promise.resolve(["open": false, "error": "denied"]) }
          guard UIApplication.shared.applicationState != .background,
            let window = self.appContext?.utilities?.currentViewController()?.view.window
          else { return promise.resolve(["open": false]) }
          let preview = VoicePreview(
            labels: .init(snap: snap, flip: flip, close: close, move: move))
          guard preview.start() else {
            preview.stop()
            return promise.resolve(["open": false, "error": "error"])
          }
          preview.onSnap = { [weak module = self] in
            guard let module else { return 0 }
            module.snapCount += 1
            return module.snapCount
          }
          preview.onClose = { [weak module = self] error, unsent in
            module?.preview = nil
            module?.unsent = unsent
            module?.previewError = error
          }
          window.addSubview(preview)
          preview.place(in: window)
          self.preview = preview
          promise.resolve(["open": true])
        }
      }
    }.runOnQueue(.main)

    AsyncFunction("syncPreview") {
      (id: String, status: String, canSnap: Bool, ack: Int, keepClear: Double) -> [String: Any] in
      guard self.callId == id, let preview = self.preview else {
        return self.closedPreview()
      }
      preview.sync(status: status, canSnap: canSnap, ack: ack, keepClear: CGFloat(keepClear))
      guard let snap = preview.snap else { return ["open": true] }
      return ["open": true, "snap": ["seq": snap.seq, "jpeg": snap.jpeg]]
    }.runOnQueue(.main)

    AsyncFunction("closePreview") { (id: String) -> [String: Any] in
      guard self.callId == id else { return ["open": false] }
      if let snap = self.preview?.snap { self.unsent = snap }
      self.closePreview()
      return self.closedPreview()
    }.runOnQueue(.main)

    AsyncFunction("cameraSettings") {
      if let url = URL(string: UIApplication.openSettingsURLString) {
        UIApplication.shared.open(url)
      }
    }.runOnQueue(.main)

    AsyncFunction("captureFrame") {
      (id: String, cancel: String, capture: String, mic: String, promise: Promise) in
      guard self.callId == id, self.call?.live == true, !self.capturing, self.preview == nil,
        UIApplication.shared.applicationState == .active
      else { return promise.resolve("cancel") }
      self.previewRequest += 1
      self.capturing = true
      AVCaptureDevice.requestAccess(for: .video) { granted in
        DispatchQueue.main.async {
          guard self.callId == id, self.call?.live == true, self.capturing else {
            return promise.resolve("cancel")
          }
          guard granted else {
            self.capturing = false
            return promise.resolve("denied")
          }
          guard let presenter = self.appContext?.utilities?.currentViewController(),
            UIApplication.shared.applicationState != .background
          else {
            self.capturing = false
            return promise.resolve("cancel")
          }
          let camera = VoiceCamera()
          camera.labels = (cancel, capture, mic)
          self.camera = camera
          camera.complete = { [weak module = self] value in
            guard let self = module, self.callId == id else { return promise.resolve("cancel") }
            self.camera = nil
            self.capturing = false
            promise.resolve(self.call?.live == true ? value : "cancel")
          }
          camera.modalPresentationStyle = .fullScreen
          presenter.present(camera, animated: true)
        }
      }
    }.runOnQueue(.main)

    AsyncFunction("stop") { (id: String) in self.stop(id) }.runOnQueue(.main)

    AsyncFunction("setSpeaker") { (id: String, enabled: Bool) in
      guard self.callId == id else { return }
      try self.call?.setSpeaker(enabled)
    }.runOnQueue(.main)
  }

  private func publish(_ id: String, _ state: String, _ detail: String? = nil) {
    guard callId == id else { return }
    sendEvent("onCallStatus", ["callId": id, "state": state, "detail": detail ?? state])
    if state != "live" { stop(id) }
  }

  // A photo taken just before the preview closed is still handed over, once.
  private func closedPreview() -> [String: Any] {
    var state: [String: Any] = ["open": false]
    if let error = previewError { state["error"] = error }
    if let snap = unsent { state["snap"] = ["seq": snap.seq, "jpeg": snap.jpeg] }
    unsent = nil
    return state
  }

  private func closePreview() {
    previewRequest += 1
    preview?.stop()
    preview = nil
    previewError = nil
  }

  private func stop(_ id: String) {
    guard callId == id else { return }
    closePreview()
    snapCount = 0
    unsent = nil
    camera?.finish("cancel")
    camera = nil
    capturing = false
    callId = nil
    let previous = call
    call = nil
    previous?.stop()
  }

  private func askForMicrophone(_ complete: @escaping (Bool) -> Void) {
    if #available(iOS 17, *) {
      AVAudioApplication.requestRecordPermission(completionHandler: complete)
    } else {
      AVAudioSession.sharedInstance().requestRecordPermission(complete)
    }
  }
}

// Capture a single video sample without allowing AVFoundation to reconfigure WebRTC audio.
private final class VoiceCamera: UIViewController, AVCaptureVideoDataOutputSampleBufferDelegate {
  var labels = ("", "", "")
  var complete: ((String) -> Void)?
  private let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "orca.voice.camera")
  private let samples = DispatchQueue(label: "orca.voice.sample")
  private let output = AVCaptureVideoDataOutput()
  private lazy var preview = AVCaptureVideoPreviewLayer(session: session)
  private var taking = false
  private let shutter = UIButton(type: .system)
  private let zoom = VoiceZoom()

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    for name in [
      AVCaptureSession.wasInterruptedNotification, AVCaptureSession.runtimeErrorNotification,
    ] {
      NotificationCenter.default.addObserver(
        self, selector: #selector(failed(_:)), name: name, object: session)
    }
    let caption = UILabel()
    caption.text = labels.2
    caption.textColor = .white
    caption.font = .preferredFont(forTextStyle: .footnote)
    caption.adjustsFontForContentSizeCategory = true
    caption.numberOfLines = 0
    caption.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(caption)
    NSLayoutConstraint.activate([
      caption.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      caption.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -24),
      caption.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
    ])
    session.automaticallyConfiguresApplicationAudioSession = false
    session.usesApplicationAudioSession = false
    guard
      let input = voiceCameraInput(.back), session.canAddInput(input),
      session.canAddOutput(output)
    else {
      DispatchQueue.main.async { self.finish("error") }
      return
    }
    session.sessionPreset = .hd1280x720
    session.addInput(input)
    session.addOutput(output)
    zoom.attach(input.device)
    view.addGestureRecognizer(
      UIPinchGestureRecognizer(target: zoom, action: #selector(VoiceZoom.pinch(_:))))
    output.alwaysDiscardsLateVideoFrames = true
    preview.videoGravity = .resizeAspect
    view.layer.addSublayer(preview)
    let cancel = UIButton(type: .system)
    cancel.configuration = .gray()
    cancel.accessibilityLabel = labels.0
    cancel.setTitle(labels.0, for: .normal)
    cancel.addAction(UIAction { [weak self] _ in self?.finish("cancel") }, for: .touchUpInside)
    shutter.configuration = .filled()
    shutter.accessibilityLabel = labels.1
    shutter.setTitle(labels.1, for: .normal)
    shutter.addAction(
      UIAction { [weak self] _ in
        guard let self else { return }
        self.shutter.isEnabled = false
        self.output.setSampleBufferDelegate(self, queue: self.samples)
      }, for: .touchUpInside)
    let buttons = UIStackView(arrangedSubviews: [cancel, zoom, shutter])
    buttons.spacing = 16
    buttons.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(buttons)
    NSLayoutConstraint.activate([
      buttons.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      buttons.bottomAnchor.constraint(
        equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
      buttons.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
    ])
    queue.async { self.session.startRunning() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in self?.finish("timeout") }
  }
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    preview.frame = view.bounds.inset(
      by: UIEdgeInsets(
        top: view.safeAreaInsets.top + 52, left: 0, bottom: view.safeAreaInsets.bottom + 64,
        right: 0))
    let orientation =
      AVCaptureVideoOrientation(
        rawValue: view.window?.windowScene?.interfaceOrientation.rawValue ?? 1) ?? .portrait
    preview.connection?.videoOrientation = orientation
    output.connection(with: .video)?.videoOrientation = orientation
  }
  func captureOutput(
    _ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
    from connection: AVCaptureConnection
  ) {
    guard !taking else { return }
    taking = true
    queue.async { self.session.stopRunning() }
    let value = voiceStill(sampleBuffer) ?? "error"
    DispatchQueue.main.async { self.finish(value) }
  }
  @objc private func failed(_ note: Notification) {
    let background =
      (note.userInfo?[AVCaptureSessionInterruptionReasonKey] as? NSNumber)?.intValue
      == AVCaptureSession.InterruptionReason.videoDeviceNotAvailableInBackground.rawValue
    DispatchQueue.main.async { self.finish(background ? "cancel" : "error") }
  }
  func finish(_ result: String) {
    NotificationCenter.default.removeObserver(self)
    guard let callback = complete else { return }
    complete = nil
    output.setSampleBufferDelegate(nil, queue: nil)
    queue.async { self.session.stopRunning() }
    dismiss(animated: false)
    callback(result)
  }
}
