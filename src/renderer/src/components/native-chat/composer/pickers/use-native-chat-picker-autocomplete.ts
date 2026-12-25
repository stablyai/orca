import { useCallback, useMemo } from 'react'
import {
  deriveComposerAutocomplete,
  type ComposerAutocomplete
} from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'

type AutocompleteInputs = Parameters<typeof deriveComposerAutocomplete>

export type NativeChatPickerMenus = {
  /** This agent has a `/` menu to list: commands, or skills it reads or reports. */
  slashMenu: boolean
  /** The menu a draft would open with the caret at `caret`, read as typing it would. */
  menuAt: (value: string, caret: number) => ComposerAutocomplete['mode']
}

/** The menu the draft has open, and which one another draft would open. */
export function useNativeChatPickerAutocomplete({
  draft,
  caret,
  recalledFromHistory,
  disabled,
  pickerCommands,
  profile,
  discovery,
  dismissedKey,
  sessionSkills,
  commandAvailable,
  mentionNameMatches,
  skillsChecking
}: {
  draft: string
  caret: number
  recalledFromHistory: boolean
  disabled: boolean
  pickerCommands: AutocompleteInputs[2]
  profile: AutocompleteInputs[4]
  discovery: NonNullable<AutocompleteInputs[5]> & { skills: AutocompleteInputs[3] }
  dismissedKey: string | null
  sessionSkills: AutocompleteInputs[7]
  commandAvailable: AutocompleteInputs[8]
  mentionNameMatches: AutocompleteInputs[9]
  skillsChecking: boolean
}): NativeChatPickerMenus & { autocomplete: ComposerAutocomplete } {
  const derive = useCallback(
    (value: string, at: number, dismissed: string | null): ComposerAutocomplete =>
      disabled
        ? { mode: 'none' }
        : deriveComposerAutocomplete(
            value,
            at,
            pickerCommands,
            discovery.skills,
            profile,
            discovery,
            dismissed,
            sessionSkills,
            commandAvailable,
            mentionNameMatches
          ),
    [
      commandAvailable,
      disabled,
      discovery,
      mentionNameMatches,
      pickerCommands,
      profile,
      sessionSkills
    ]
  )
  const derived = useMemo<ComposerAutocomplete>(
    () => (recalledFromHistory ? { mode: 'none' } : derive(draft, caret, dismissedKey)),
    [caret, derive, dismissedKey, draft, recalledFromHistory]
  )
  const autocomplete = useMemo(
    () => (skillsChecking && derived.mode === 'slash' ? { ...derived, skillsChecking } : derived),
    [derived, skillsChecking]
  )
  const menuAt = useCallback((value: string, at: number) => derive(value, at, null).mode, [derive])
  return {
    autocomplete,
    slashMenu: pickerCommands.length > 0 || profile !== null || (sessionSkills?.length ?? 0) > 0,
    menuAt
  }
}
