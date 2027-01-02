/** The app's own screens move what they show at once. */
export function onceFingerLifts(then: () => void): () => void {
  then()
  return () => {}
}
