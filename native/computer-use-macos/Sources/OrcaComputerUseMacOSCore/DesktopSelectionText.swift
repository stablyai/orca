import CoreGraphics
import Vision

public enum DesktopSelectionText {
    public static func recognize(_ image: CGImage) async throws -> String? {
        let request = VNRecognizeTextRequest()
        request.automaticallyDetectsLanguage = true
        try VNImageRequestHandler(cgImage: image).perform([request])
        let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
        return text.isEmpty || text.utf16.count > 65536 ? nil : text
    }
}
