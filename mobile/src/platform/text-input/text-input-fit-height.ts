// Below the cap the measured text fits, so the field gets no scrollbar: a fractional line height can
// leave a sub-pixel overflow, and a scrollbar that takes width (Android WebView's classic 12px one)
// rewraps the text this height was measured for, which re-measures and toggles the scrollbar again.
export function fitTextInputHeight(
  height: number,
  maxHeight: number
): { height: number; overflow?: 'hidden' } {
  return height < maxHeight ? { height, overflow: 'hidden' } : { height: maxHeight }
}
