export function updateScrollFade(row: HTMLElement): void {
  row.toggleAttribute('data-fade-start', row.scrollLeft > 1)
  row.toggleAttribute('data-fade-end', row.scrollLeft + row.clientWidth + 1 < row.scrollWidth)
}
