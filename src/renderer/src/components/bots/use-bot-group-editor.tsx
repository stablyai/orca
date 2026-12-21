import { useRef, useState } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotGroupPreset } from './bot-group-presets'
import { startBotGroupPreset } from './bot-group-roster-save'
import { LazyBotGroupMembersDialog } from './lazy-bot-dialogs'

type Editing = { group?: BotGroup; preset?: BotGroupPreset }

/** Opens the group members dialog to edit a group, create one, or finish a preset that cannot start alone. */
export function useBotGroupEditor(bots: readonly Bot[], windowScoped: boolean) {
  const [editing, setEditing] = useState<Editing | null>(null)
  const starting = useRef(false)
  const newGroup = (preset?: BotGroupPreset): void => {
    if (!preset) {
      setEditing({})
      return
    }
    if (starting.current) {
      return
    }
    starting.current = true
    void startBotGroupPreset(preset, bots)
      .then((started) => {
        if (!started) {
          setEditing({ preset })
        }
      })
      .finally(() => {
        starting.current = false
      })
  }
  return {
    open: editing !== null,
    edit: (group: BotGroup) => setEditing({ group }),
    newGroup,
    dialog: editing ? (
      <LazyBotGroupMembersDialog
        group={editing.group}
        preset={editing.preset}
        availableBots={windowScoped ? bots : undefined}
        onClose={() => setEditing(null)}
      />
    ) : null
  }
}
