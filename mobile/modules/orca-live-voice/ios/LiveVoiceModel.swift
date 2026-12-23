import Foundation

struct LiveVoiceModel {
  private(set) var blocked = false

  mutating func stop() { blocked = true }

  mutating func receive(_ data: Data) {
    guard !blocked,
      let event = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let type = event["type"] as? String,
      ["session.created", "session.started", "session.updated"].contains(type)
    else { return }
    guard let session = event["session"] as? [String: Any],
      let model = session["model"], !(model is NSNull)
    else { return }
    if model as? String != "gpt-live-1.2" { stop() }
  }
}

// ImageIO inserts EXIF and IPTC even for bare pixels. Keep only JPEG coding segments.
func voiceJPEG(_ data: Data) -> Data? {
  guard data.count <= 384000, data.starts(with: [255, 216]), data.suffix(2) == Data([255, 217])
  else { return nil }
  var output = Data([255, 216])
  var offset = 2
  while offset + 4 < data.count {
    guard data[offset] == 255 else { return nil }
    let marker = data[offset + 1]
    let size = Int(data[offset + 2]) * 256 + Int(data[offset + 3])
    let end = offset + 2 + size
    guard size >= 2, end < data.count else { return nil }
    if marker == 218 {
      output.append(data[offset...])
      return output
    }
    if !(224...239).contains(marker) && marker != 254 { output.append(data[offset..<end]) }
    offset = end
  }
  return nil
}
