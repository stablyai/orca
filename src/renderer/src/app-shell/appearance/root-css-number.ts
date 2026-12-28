/** Leave the CSS fallback in charge at the default, without forcing a computed style read. */
export function syncRootCssNumber(name: string, value: number, fallback: number): void {
  const style = document.documentElement.style
  if (Number(style.getPropertyValue(name) || fallback) === value) {
    return
  }
  if (value === fallback) {
    style.removeProperty(name)
  } else {
    style.setProperty(name, String(value))
  }
}
