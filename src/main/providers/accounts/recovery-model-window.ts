export function recoveryModelWindow(model?: string) {
  return /^(?:claude-)?fable(?:-|$)/i.test(model ?? '') ? 'fableWeekly' : undefined
}
