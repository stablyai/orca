export function assertSettingsUpdateApplied(applied: boolean, rejectIfSkipped?: boolean): void {
  if (!applied && rejectIfSkipped) {
    throw new Error('Settings update was superseded before it could be saved.')
  }
}
