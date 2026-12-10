import CoreGraphics

/// What the encoded frame covers, in points relative to the original window (not screenshot pixels).
public enum PreviewCaptureArea {
    public static func window(_ window: CGRect, imageHeight: Int, trimmedPixels: Int) -> [String: CGFloat] {
        let top = CGFloat(trimmedPixels) * window.height / CGFloat(imageHeight)
        return area(window.divided(atDistance: top, from: .minYEdge).remainder, window: window)
    }

    public static func area(_ area: CGRect, window: CGRect) -> [String: CGFloat] {
        [
            "x": area.minX - window.minX, "y": area.minY - window.minY,
            "width": area.width, "height": area.height,
            "windowWidth": window.width, "windowHeight": window.height,
        ]
    }
}
