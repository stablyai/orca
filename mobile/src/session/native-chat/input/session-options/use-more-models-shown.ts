import { useState } from 'react'
import type { SessionOptionDescriptor } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import { isCurrentModelFolded } from '../../../../../../src/shared/agent-session/options/model-catalog/legacy-agent-models'

/** Legacy models, or every unpinned one, wait behind More models, as compact pickers do without search; shown when the chat is on one of them, then follows the user until reset. */
export function useMoreModelsShown(
  model: SessionOptionDescriptor | undefined,
  pinned?: readonly string[]
) {
  const [toggled, setToggled] = useState<boolean | null>(null)
  const kind = model?.kind
  const onMoreChoice =
    kind?.type === 'select' &&
    [kind.currentValue, model?.fallbackModel].some((id) =>
      isCurrentModelFolded(kind.choices, id, pinned)
    )
  // Latch it so a pick in the open drawer never collapses rows under the finger.
  if (toggled === null && onMoreChoice) {
    setToggled(true)
  }
  const shown = toggled ?? onMoreChoice
  return { shown, onToggle: () => setToggled(!shown), reset: () => setToggled(null), pinned }
}
