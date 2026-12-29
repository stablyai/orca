/** Under macOS Lockdown Mode, Apple Color Emoji is decoded by an ImageIO service that Chromium's
 *  renderer sandbox cannot reach: every emoji takes its space but draws nothing. */
function systemEmojiDrawsBlank(): boolean {
  const canvas = new OffscreenCanvas(32, 32)
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) {
    return false
  }
  context.font = '24px sans-serif'
  context.textBaseline = 'top'
  context.fillText('\u{1F600}', 0, 0)
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    if (pixels[alpha] !== 0) {
      return false
    }
  }
  return true
}

self.postMessage(systemEmojiDrawsBlank())
