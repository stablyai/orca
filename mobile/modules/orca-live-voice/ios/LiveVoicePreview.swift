import AVFoundation
import ImageIO
import UIKit

// One metadata-free JPEG small enough for the paired frame pipeline.
func voiceStill(_ sampleBuffer: CMSampleBuffer) -> String? {
  guard let pixel = CMSampleBufferGetImageBuffer(sampleBuffer) else { return nil }
  let source = CIImage(cvPixelBuffer: pixel)
  let context = CIContext()
  for scale in [1.0, 0.75, 0.5] {
    let image = source.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
    guard let cg = context.createCGImage(image, from: image.extent) else { continue }
    let data = NSMutableData()
    guard
      let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil)
    else { continue }
    CGImageDestinationAddImage(
      destination, cg, [kCGImageDestinationLossyCompressionQuality: 0.75] as CFDictionary)
    if CGImageDestinationFinalize(destination), let cleaned = voiceJPEG(data as Data) {
      let value = cleaned.base64EncodedString()
      if value.utf8.count <= 512_000 { return value }
    }
  }
  return nil
}

// A movable camera panel over the app. It never touches the call's audio session.
final class VoicePreview: UIView, AVCaptureVideoDataOutputSampleBufferDelegate {
  struct Labels {
    let snap: String
    let flip: String
    let close: String
    let move: String
  }

  private(set) var snap: (seq: Int, jpeg: String)?
  var onSnap: (() -> Int)?
  var onClose: ((_ error: String?, _ unsent: (seq: Int, jpeg: String)?) -> Void)?

  private let session = AVCaptureSession()
  private let queue = DispatchQueue(label: "orca.voice.preview")
  private let samples = DispatchQueue(label: "orca.voice.preview.sample")
  private let output = AVCaptureVideoDataOutput()
  private lazy var video = AVCaptureVideoPreviewLayer(session: session)
  private let screen = UIView()
  private let handle = UIImageView(image: UIImage(systemName: "line.3.horizontal"))
  private let flip = UIButton(type: .system)
  private let close = UIButton(type: .system)
  private let shutter = UIButton(type: .system)
  private let status = UILabel()
  private let zoom = VoiceZoom()
  private var position = AVCaptureDevice.Position.back
  private var canSnap = false
  private var taking = false
  private var closing = false
  private var keepClear: CGFloat = 0
  private var origin: CGPoint?
  // Written on the main queue, consumed once on the sample queue.
  private var wantsSample = false
  private let lock = NSLock()

  init(labels: Labels) {
    super.init(frame: .zero)
    backgroundColor = .secondarySystemBackground
    layer.cornerRadius = 12
    layer.borderWidth = 1
    layer.borderColor = UIColor.separator.cgColor
    layer.shadowOpacity = 0.3
    layer.shadowRadius = 8
    layer.shadowOffset = CGSize(width: 0, height: 4)
    screen.backgroundColor = .black
    screen.clipsToBounds = true
    video.videoGravity = .resizeAspect
    screen.layer.addSublayer(video)
    handle.contentMode = .center
    handle.tintColor = .secondaryLabel
    handle.isAccessibilityElement = true
    handle.accessibilityLabel = labels.move
    handle.accessibilityCustomActions = [
      UIAccessibilityCustomAction(name: labels.move) { [weak self] _ in
        self?.moveToNextCorner()
        return true
      }
    ]
    flip.setImage(UIImage(systemName: "arrow.triangle.2.circlepath.camera"), for: .normal)
    flip.accessibilityLabel = labels.flip
    flip.addAction(UIAction { [weak self] _ in self?.flipCamera() }, for: .touchUpInside)
    close.setImage(UIImage(systemName: "xmark"), for: .normal)
    close.accessibilityLabel = labels.close
    close.addAction(UIAction { [weak self] _ in self?.dismiss() }, for: .touchUpInside)
    var configuration = UIButton.Configuration.filled()
    configuration.title = labels.snap
    configuration.buttonSize = .small
    shutter.configuration = configuration
    shutter.accessibilityLabel = labels.snap
    shutter.addAction(UIAction { [weak self] _ in self?.take() }, for: .touchUpInside)
    status.font = .preferredFont(forTextStyle: .caption1)
    status.adjustsFontForContentSizeCategory = true
    status.maximumContentSizeCategory = .extraExtraLarge
    status.textColor = .label
    status.textAlignment = .center
    status.numberOfLines = 3
    status.adjustsFontSizeToFitWidth = true
    for view in [screen, zoom, handle, flip, close, status, shutter] { addSubview(view) }
    let pan = UIPanGestureRecognizer(target: self, action: #selector(drag(_:)))
    pan.maximumNumberOfTouches = 1
    addGestureRecognizer(pan)
    addGestureRecognizer(
      UIPinchGestureRecognizer(target: zoom, action: #selector(VoiceZoom.pinch(_:))))
    update()
  }

  required init?(coder: NSCoder) { nil }

  func start() -> Bool {
    session.automaticallyConfiguresApplicationAudioSession = false
    session.usesApplicationAudioSession = false
    session.sessionPreset = .hd1280x720
    output.alwaysDiscardsLateVideoFrames = true
    guard let input = voiceCameraInput(position), session.canAddInput(input), session.canAddOutput(output)
    else { return false }
    session.addInput(input)
    session.addOutput(output)
    zoom.attach(input.device)
    output.setSampleBufferDelegate(self, queue: samples)
    for name in [
      AVCaptureSession.wasInterruptedNotification, AVCaptureSession.runtimeErrorNotification,
    ] {
      NotificationCenter.default.addObserver(
        self, selector: #selector(failed(_:)), name: name, object: session)
    }
    flip.isHidden = voiceCameraInput(.front) == nil || voiceCameraInput(.back) == nil
    queue.async { self.session.startRunning() }
    return true
  }

  func stop() {
    NotificationCenter.default.removeObserver(self)
    onSnap = nil
    onClose = nil
    snap = nil
    output.setSampleBufferDelegate(nil, queue: nil)
    queue.async { self.session.stopRunning() }
    removeFromSuperview()
  }

  func sync(status text: String, canSnap: Bool, ack: Int, keepClear: CGFloat) {
    if let pending = snap, ack >= pending.seq { snap = nil }
    self.canSnap = canSnap
    self.keepClear = keepClear
    if status.text != text {
      status.text = text
      UIAccessibility.post(notification: .announcement, argument: text)
    }
    update()
    setNeedsLayout()
    superview.map { place(in: $0) }
  }

  private func update() {
    shutter.isEnabled = canSnap && !taking && snap == nil
    flip.isEnabled = !taking
  }

  private func flipCamera() {
    let next: AVCaptureDevice.Position = position == .back ? .front : .back
    guard let replacement = voiceCameraInput(next) else { return }
    position = next
    queue.async {
      self.session.beginConfiguration()
      let previous = self.session.inputs
      previous.forEach { self.session.removeInput($0) }
      if self.session.canAddInput(replacement) {
        self.session.addInput(replacement)
      } else {
        previous.forEach { self.session.addInput($0) }
      }
      self.session.commitConfiguration()
      let device = (self.session.inputs.first as? AVCaptureDeviceInput)?.device
      DispatchQueue.main.async {
        if let device { self.zoom.attach(device) }
        self.setNeedsLayout()
      }
    }
  }

  private func take() {
    guard shutter.isEnabled else { return }
    taking = true
    update()
    lock.withLock { wantsSample = true }
  }

  func captureOutput(
    _ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
    from connection: AVCaptureConnection
  ) {
    let wanted = lock.withLock {
      defer { wantsSample = false }
      return wantsSample
    }
    guard wanted else { return }
    let jpeg = voiceStill(sampleBuffer)
    DispatchQueue.main.async {
      self.took(jpeg)
    }
  }

  private func took(_ jpeg: String?) {
    guard taking else { return }
    taking = false
    if let jpeg, let seq = onSnap?() { snap = (seq, jpeg) }
    update()
    if closing { finish(nil) }
  }

  // A shot still being taken goes out before the preview closes.
  private func dismiss() {
    guard taking else { return finish(nil) }
    closing = true
    isHidden = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.finish(nil) }
  }

  @objc private func failed(_ note: Notification) {
    let background =
      (note.userInfo?[AVCaptureSessionInterruptionReasonKey] as? NSNumber)?.intValue
      == AVCaptureSession.InterruptionReason.videoDeviceNotAvailableInBackground.rawValue
    DispatchQueue.main.async { self.finish(background ? nil : "error") }
  }

  private func finish(_ error: String?) {
    let callback = onClose
    let unsent = snap
    stop()
    callback?(error, unsent)
  }

  func place(in container: UIView) {
    let safe = container.bounds.inset(by: container.safeAreaInsets)
    let bottom = min(safe.maxY, container.bounds.maxY - keepClear) - 8
    let width: CGFloat = 176
    let chrome: CGFloat = 44 + 44 + 52
    let height = chrome + min(240, max(96, bottom - safe.minY - 8 - chrome))
    let at = origin ?? CGPoint(x: safe.maxX - width - 8, y: safe.minY + 8)
    let next = CGRect(
      x: min(max(at.x, safe.minX + 8), safe.maxX - width - 8),
      y: max(safe.minY + 8, min(at.y, bottom - height)),
      width: width, height: height)
    if frame != next { frame = next }
  }

  private func moveToNextCorner() {
    guard let container = superview else { return }
    let safe = container.bounds.inset(by: container.safeAreaInsets)
    let right = frame.midX > safe.midX
    let top = frame.midY < safe.midY
    origin = CGPoint(
      x: right == top ? safe.minX : safe.maxX,
      y: right == top ? frame.minY : (top ? safe.maxY : safe.minY))
    place(in: container)
    UIAccessibility.post(notification: .layoutChanged, argument: handle)
  }

  @objc private func drag(_ gesture: UIPanGestureRecognizer) {
    guard let container = superview else { return }
    let move = gesture.translation(in: container)
    gesture.setTranslation(.zero, in: container)
    origin = CGPoint(x: frame.minX + move.x, y: frame.minY + move.y)
    place(in: container)
    // Keep the clamped position so dragging back from an edge responds immediately.
    origin = frame.origin
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let width = bounds.width
    handle.frame = CGRect(x: 0, y: 0, width: width - 88, height: 44)
    flip.frame = CGRect(x: width - 88, y: 0, width: 44, height: 44)
    close.frame = CGRect(x: width - 44, y: 0, width: 44, height: 44)
    screen.frame = CGRect(x: 0, y: 44, width: width, height: bounds.height - 140)
    video.frame = screen.bounds
    zoom.frame = CGRect(x: (width - 64) / 2, y: screen.frame.maxY - 44, width: 64, height: 44)
    status.frame = CGRect(x: 6, y: screen.frame.maxY, width: width - 12, height: 44)
    shutter.frame = CGRect(x: 8, y: status.frame.maxY, width: width - 16, height: 44)
    let orientation =
      AVCaptureVideoOrientation(
        rawValue: window?.windowScene?.interfaceOrientation.rawValue ?? 1) ?? .portrait
    video.connection?.videoOrientation = orientation
    output.connection(with: .video)?.videoOrientation = orientation
  }
}
