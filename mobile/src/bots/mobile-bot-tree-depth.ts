import { spacing } from '../theme/mobile-theme'

export const BOT_TREE_DEPTH_STEP = 24

export function mobileBotTreeInset(depth: number): number {
  return spacing.lg + Math.max(0, depth) * BOT_TREE_DEPTH_STEP
}
