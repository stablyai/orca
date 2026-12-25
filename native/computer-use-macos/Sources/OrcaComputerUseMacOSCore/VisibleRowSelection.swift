import CoreGraphics

/// Why: NSTableView's frame spans the full document, so rows must be clipped to the visible viewport (#56322).
public enum VisibleRowSelection {
    public static let maxFallbackRows = 20

    public static func clipRect(
        windowSize: CGSize,
        parentFrame: CGRect?,
        scrollAreaFrames: [CGRect]
    ) -> CGRect? {
        var clip: CGRect?
        if windowSize.width > 0, windowSize.height > 0 {
            clip = CGRect(origin: .zero, size: windowSize)
        }
        for scrollAreaFrame in scrollAreaFrames where !scrollAreaFrame.isEmpty {
            clip = clip.map { $0.intersection(scrollAreaFrame) } ?? scrollAreaFrame
        }
        if let parentFrame, !parentFrame.isEmpty {
            clip = clip.map { $0.intersection(parentFrame) } ?? parentFrame
        }
        guard let clip, !clip.isEmpty else { return nil }
        return clip
    }

    public static func select<Row>(
        visibleRows: [Row]?,
        allRows: () -> [Row],
        clipRect: CGRect?,
        rowFrame: (Row) -> CGRect?
    ) -> [Row] {
        if let visibleRows, !visibleRows.isEmpty {
            guard let clipRect else { return Array(visibleRows.prefix(maxFallbackRows)) }
            let intersecting = visibleRows.filter { row in
                guard let frame = rowFrame(row), !frame.isEmpty else { return false }
                return frame.intersects(clipRect)
            }
            if !intersecting.isEmpty {
                return intersecting
            }
        }
        let rows = allRows()
        if !rows.isEmpty, let clipRect {
            let intersecting = rows.filter { row in
                guard let frame = rowFrame(row), !frame.isEmpty else { return false }
                return frame.intersects(clipRect)
            }
            if !intersecting.isEmpty {
                return intersecting
            }
        }
        if let visibleRows, !visibleRows.isEmpty {
            return Array(visibleRows.prefix(maxFallbackRows))
        }
        return Array(rows.prefix(maxFallbackRows))
    }
}
