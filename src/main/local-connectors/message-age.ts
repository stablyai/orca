const DIRECT_MAX_AGE_SEC = 86_400
const GROUP_MAX_AGE_SEC = 1_800

/** A message that waited in the chat app for this long is not asked any more. */
export const isTooOldToAnswer = (sentAt: number, inGroup: boolean, now: number): boolean =>
  Math.floor(now / 1_000) - sentAt / 1_000 > (inGroup ? GROUP_MAX_AGE_SEC : DIRECT_MAX_AGE_SEC)
