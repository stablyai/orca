/** Whether a control's visible label is hidden or cut short, so its tooltip has something to add. */
export function isLabelCutOff(label: HTMLElement | null): boolean {
  return !label || label.clientWidth === 0 || label.scrollWidth > label.clientWidth
}
