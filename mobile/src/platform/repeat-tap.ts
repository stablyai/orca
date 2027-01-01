/** The app's own rule is in React Native's Pressability (patches/react-native) and keeps one length. */
export function stretchDoubleTap(_ms: number): void {}
export function noteRowsMoving(_ms: number): void {}
export const MOVES_ON = {}
/** The app counts from the lift: no screen it draws itself has a button that asks. */
export const pressLandedAt = (): number => performance.now()
export const touchLandedAt = pressLandedAt
