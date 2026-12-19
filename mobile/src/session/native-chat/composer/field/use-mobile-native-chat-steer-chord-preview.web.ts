import { useEffect, useRef, useState } from 'react'
import { isStructuredAgentSessionHostCommand } from '../../../../../../src/shared/agent-session/view/structured-agent-session-composer'
import { agentSessionInteractionCommand } from '../../../../../../src/shared/agent-session/options/permissions/agent-session-interaction-mode'
import { primaryModifierKey } from '../../../../platform/keyboard/primary-modifier-key'
import { createNativeChatSteerChordPreviewHook } from '../../../../../../src/shared/native-chat/input/composer/use-native-chat-steer-chord-preview'
import { readMobileNativeChatPickedSkills } from '../drafts/mobile-native-chat-draft-store'
import type {
  MobileNativeChatSteerChordPreview,
  MobileNativeChatSteerChordPreviewInput
} from './use-mobile-native-chat-steer-chord-preview'

const useNativeChatSteerChordPreview = createNativeChatSteerChordPreviewHook({
  useEffect,
  useRef,
  useState
})

/** Desktop's held Cmd/Ctrl cue on a hardware keyboard: Send shows what Cmd/Ctrl+Enter would do. */
export function useMobileNativeChatSteerChordPreview({
  root,
  value,
  draftScopeKey,
  attachmentCount,
  annotationCount = 0,
  structured,
  agent,
  snapshot,
  followUp,
  steerHead,
  pickerOpen,
  sendAlternate
}: MobileNativeChatSteerChordPreviewInput): MobileNativeChatSteerChordPreview {
  const hasDraft = value.trim() !== '' || attachmentCount > 0 || annotationCount > 0
  // A typed chat command runs as itself, so the chord sends it no differently; a picked
  // interaction-mode skill (/plan) is a message, as the phone's send reads it.
  const deliversMessage =
    !structured ||
    (agentSessionInteractionCommand(agent ?? '', value) !== null &&
      draftScopeKey != null &&
      readMobileNativeChatPickedSkills(draftScopeKey).some(
        (skill) => value.trimEnd().toLowerCase() === `/${skill.name}`.toLowerCase()
      )) ||
    !isStructuredAgentSessionHostCommand(
      value,
      structured.threadGoal?.changes === 'host',
      agent ?? undefined,
      snapshot ?? [],
      structured.mcpPanel != null,
      {
        conversationCommands: structured.catalog.conversationCommands,
        sessionCommands: structured.catalog.reported
      }
    )
  // The keyboard submit's own reading: the other way only where the follow-up offers one.
  const alternateSend =
    deliversMessage && followUp?.offersChoice
      ? followUp.action === 'queue'
        ? ('steer' as const)
        : ('queue' as const)
      : undefined
  const offersChoice = followUp?.offersChoice === true
  const chord = useNativeChatSteerChordPreview(
    root,
    {
      alternateSend,
      hasDraft,
      chordSteersHead: steerHead?.steers(offersChoice) === true
    },
    steerHead && (() => steerHead.run(offersChoice)),
    sendAlternate,
    pickerOpen,
    primaryModifierKey()
  )
  const lit = chord.preview === 'steer-queued'
  const light = steerHead?.light
  useEffect(() => {
    if (!light || !lit) {
      return
    }
    light(true)
    return () => light(false)
  }, [light, lit])
  return chord
}
