import ExpoModulesCore
import UIKit

// Why: iPhone Duo reserves part of the window for its fold (when partially folded) and its
// camera, and neither shows up in the safe area. React Native has no view of either, so the
// window's active regions are reported here in window points, the root view's coordinates.
public class OrcaReservedRegionsModule: Module {
  private var probes: [UIView] = []
  private var keyWindowObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("OrcaReservedRegions")

    Events("onChange", "onKeyboardInsetChange")

    OnStartObserving {
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.installProbes()
        // A reconnected scene brings a new window; the probes follow it.
        self.keyWindowObserver = NotificationCenter.default.addObserver(
          forName: UIWindow.didBecomeKeyNotification, object: nil, queue: .main
        ) { [weak self] _ in
          self?.installProbes()
        }
      }
    }

    OnStopObserving {
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        if let keyWindowObserver = self.keyWindowObserver {
          NotificationCenter.default.removeObserver(keyWindowObserver)
        }
        self.keyWindowObserver = nil
        self.removeProbes()
      }
    }
  }

  private func installProbes() {
    guard let window = UIApplication.shared.delegate?.window ?? nil,
      probes.first?.window !== window
    else {
      return
    }
    removeProbes()
    let keyboardProbe = KeyboardInsetProbe(frame: window.bounds)
    keyboardProbe.onChange = { [weak self] inset in
      self?.sendEvent("onKeyboardInsetChange", ["keyboardInset": Double(inset)])
    }
    probes = [keyboardProbe]
    #if canImport(UIKit, _version: 9127.0.85)
      // 9127.0.85 is UIKit in the iOS 27.1 SDK, the first with reserved regions; older Xcodes skip this.
      if #available(iOS 27.1, *) {
        let regionsProbe = ReservedRegionsProbe(frame: window.bounds)
        regionsProbe.onChange = { [weak self] payload in
          self?.sendEvent("onChange", payload)
        }
        probes.append(regionsProbe)
      }
    #endif
    // Invisible full-window views, laid out on every window resize.
    for probe in probes {
      probe.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      probe.isUserInteractionEnabled = false
      probe.isAccessibilityElement = false
      window.insertSubview(probe, at: 0)
    }
  }

  private func removeProbes() {
    for probe in probes {
      probe.removeFromSuperview()
    }
    probes = []
  }
}

#if canImport(UIKit, _version: 9127.0.85)
  /// Laid out on every window resize and safe-area change, and UIKit lays it out again when the
  /// reserved regions it read change (a fold that keeps the size).
  @available(iOS 27.1, *)
  private final class ReservedRegionsProbe: UIView {
    var onChange: (([String: Any]) -> Void)?
    private var reported: ReservedRegionsSnapshot?

    override func safeAreaInsetsDidChange() {
      super.safeAreaInsetsDidChange()
      setNeedsLayout()
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      guard let window else { return }
      // Same top as the root's (OrcaWindowControlsInset), so pages clear iPad window controls too.
      var safeAreaInsets = window.safeAreaInsets
      safeAreaInsets.top = max(
        safeAreaInsets.top, window.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top)
      let snapshot = ReservedRegionsSnapshot(
        divisions: window.reservedRegions(kind: .division).map(\.frame),
        hasFoldDivision: !window.reservedRegions(kind: .division, options: .includeInactive).isEmpty,
        occlusions: window.reservedRegions(kind: .occlusion).map(\.frame),
        windowBounds: window.bounds,
        windowSafeAreaInsets: safeAreaInsets
      )
      // The first layout always reports, so a listener starts from the real state.
      guard snapshot != reported else { return }
      reported = snapshot
      onChange?(snapshot.payload)
    }
  }

  private struct ReservedRegionsSnapshot: Equatable {
    let divisions: [CGRect]
    let hasFoldDivision: Bool
    let occlusions: [CGRect]
    let windowBounds: CGRect
    let windowSafeAreaInsets: UIEdgeInsets

    var payload: [String: Any] {
      [
        "divisions": divisions.map(Self.rectPayload),
        "hasFoldDivision": hasFoldDivision,
        "occlusions": occlusions.map(Self.rectPayload),
        "windowSafeArea": [
          "bounds": Self.rectPayload(windowBounds),
          "insets": [
            "top": Double(windowSafeAreaInsets.top),
            "right": Double(windowSafeAreaInsets.right),
            "bottom": Double(windowSafeAreaInsets.bottom),
            "left": Double(windowSafeAreaInsets.left),
          ],
        ],
      ]
    }

    private static func rectPayload(_ rect: CGRect) -> [String: Double] {
      [
        "x": Double(rect.minX), "y": Double(rect.minY), "width": Double(rect.width),
        "height": Double(rect.height),
      ]
    }
  }
#endif
