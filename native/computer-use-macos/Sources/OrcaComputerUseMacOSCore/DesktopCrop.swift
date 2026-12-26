import CoreGraphics

public struct DesktopCrop {
    public let source: CGRect
    public let width: Int
    public let height: Int

    // A chat image's limits (AGENT_IMAGE_MAX_LONG_EDGE and AGENT_IMAGE_MAX_BYTES in clipboard-image.ts).
    public static let chatImageMaxEdge: CGFloat = 2000
    public static let chatImageMaxBytes = 3_932_160

    // Quartz points, including negative display origins. Never round out into adjacent pixels.
    public init?(_ rect: CGRect, display: CGRect, scale: CGFloat) {
        guard scale.isFinite, scale > 0, scale <= 4, !rect.isEmpty, display.contains(rect) else { return nil }
        let local = rect.offsetBy(dx: -display.minX, dy: -display.minY)
        let x = ceil(local.minX * scale), y = ceil(local.minY * scale)
        let w = floor(local.maxX * scale) - x, h = floor(local.maxY * scale) - y
        guard w >= 1, h >= 1, w <= 4096, h <= 4096, w * h <= 4_194_304 else { return nil }
        width = Int(w)
        height = Int(h)
        source = CGRect(x: x / scale, y: y / scale, width: w / scale, height: h / scale)
    }

    // Largest scale up to `preferred` whose crop of `size` points is a chat image; below 1 for windows
    // longer than the edge limit, so a large window is drawn smaller instead of refused.
    public static func fittingScale(_ size: CGSize, preferred: CGFloat) -> CGFloat {
        guard size.width > 0, size.height > 0 else { return preferred }
        return min(preferred, chatImageMaxEdge / max(size.width, size.height))
    }
}
