/** The Unicode cell that Kitty image placements are drawn over. */
export const KITTY_PLACEHOLDER = 0x10EEEE;

/** These cells carry an image placement id as an underline color, without an underline. */
export function hasKittyPlaceholder(data: Uint32Array, start: number, end: number): boolean {
  for (let i = start; i < end; ++i) {
    if (data[i] === KITTY_PLACEHOLDER) {
      return true;
    }
  }
  return false;
}
