/** Complete a pending refresh only while its panel still owns the callback. */
export function finishMountedRefresh(mounted: { current: boolean }, complete: () => void): void {
  if (mounted.current) {
    complete()
  }
}
