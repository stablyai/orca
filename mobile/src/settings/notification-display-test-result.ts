export type NotificationDisplayTestResult = {
  /** What happened, in the phone's language; null when the test was abandoned. */
  readonly message: string | null
  /** Connected computers too old to push; each gets the update notice. */
  readonly outdatedHostIds: readonly string[]
}
