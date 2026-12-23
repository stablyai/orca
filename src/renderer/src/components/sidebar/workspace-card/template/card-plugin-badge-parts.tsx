import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { WorktreeCardPluginBadges } from '../plugin-badges/WorktreeCardPluginBadges'
import { cardElement } from './card-template-compiler'

const part = cardElement<WorktreeCardController>

/** Card parts that show plugin-contributed worktree badges. */
export const CARD_PLUGIN_BADGE_PARTS = {
  PluginBadges: part([], (_props, _children, card) => (
    <WorktreeCardPluginBadges
      worktree={card.worktree}
      repo={card.repo}
      isActive={card.isActive}
      onPointerDown={card.stopQuickActionPointerPropagation}
    />
  ))
}
