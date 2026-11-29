// Stable desktop release tags (vX.Y.Z); shared by the cross-version harness and the R1 protocol gate.
export const STABLE_DESKTOP_RELEASE_TAG = /^v\d+\.\d+\.\d+$/

// First-release compatibility peer while Kairo has no stable tags of its own: the immutable v1.4.214
// release commit inherited from the fork. It is a protocol peer, not Kairo's product version; once
// Kairo publishes vX.Y.Z, the newest tag replaces it.
export const KAIRO_INITIAL_COMPATIBILITY_BASELINE = '7468e9cccb35a8494f76dc95a37627121113ee80'

export function compareReleaseTags(a, b) {
  const parts = (tag) =>
    tag
      .replace(/^v/, '')
      .split('.')
      .map((part) => Number.parseInt(part, 10))
      .map((value) => (Number.isFinite(value) ? value : 0))
  const left = parts(a)
  const right = parts(b)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) {
      return diff
    }
  }
  return 0
}

/** @param {string[]} tags @returns {string | null} */
export function selectLatestStableReleaseTag(tags) {
  let latest = null
  for (const tag of tags) {
    if (
      STABLE_DESKTOP_RELEASE_TAG.test(tag) &&
      (latest === null || compareReleaseTags(latest, tag) <= 0)
    ) {
      latest = tag
    }
  }
  return latest
}
