import AVFoundation
import UIKit

// Virtual cameras can zoom out past 1x on phones with an ultra-wide lens.
func voiceCameraInput(_ position: AVCaptureDevice.Position) -> AVCaptureDeviceInput? {
  let types: [AVCaptureDevice.DeviceType] = [
    .builtInTripleCamera, .builtInDualWideCamera, .builtInWideAngleCamera,
  ]
  return types.lazy
    .compactMap { AVCaptureDevice.default($0, for: .video, position: position) }
    .first.flatMap { try? AVCaptureDeviceInput(device: $0) }
}

// Shows the current zoom; tap switches 1x and the widest view (or 2x), pinch is continuous.
final class VoiceZoom: UIButton {
  private var device: AVCaptureDevice?
  // The device factor that people know as 1x.
  private var base: CGFloat = 1
  private var pinched: CGFloat = 1

  init() {
    super.init(frame: .zero)
    var style = UIButton.Configuration.gray()
    style.buttonSize = .mini
    style.cornerStyle = .capsule
    style.baseForegroundColor = .white
    style.background.backgroundColor = UIColor.black.withAlphaComponent(0.55)
    configuration = style
    isHidden = true
    addAction(UIAction { [weak self] _ in self?.toggle() }, for: .touchUpInside)
  }

  required init?(coder: NSCoder) { nil }

  // Call once the input is in the session: choosing a preset resets the zoom.
  func attach(_ device: AVCaptureDevice) {
    let wide = device.constituentDevices.contains { $0.deviceType == .builtInUltraWideCamera }
    self.device = device
    let widest = device.virtualDeviceSwitchOverVideoZoomFactors.first.map { CGFloat(truncating: $0) }
    base = wide ? widest ?? 1 : 1
    set(base)
    isHidden = false
  }

  @objc func pinch(_ gesture: UIPinchGestureRecognizer) {
    guard let device else { return }
    if gesture.state == .began { pinched = device.videoZoomFactor }
    set(pinched * gesture.scale)
  }

  private func toggle() {
    guard let device else { return }
    let atBase = abs(device.videoZoomFactor - base) < 0.05
    set(atBase ? (base > 1 ? device.minAvailableVideoZoomFactor : 2) : base)
  }

  private func set(_ factor: CGFloat) {
    guard let device, (try? device.lockForConfiguration()) != nil else { return }
    let highest = min(device.maxAvailableVideoZoomFactor, base * 5)
    device.videoZoomFactor = max(device.minAvailableVideoZoomFactor, min(factor, highest))
    device.unlockForConfiguration()
    let shown = Double(device.videoZoomFactor / base)
    configuration?.title = shown.formatted(.number.precision(.fractionLength(0...1))) + "×"
  }
}
