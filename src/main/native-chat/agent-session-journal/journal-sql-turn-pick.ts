import type { JournalSubmissionInput } from './journal-store-contracts'

type PickFields = Pick<JournalSubmissionInput, 'targetSelection' | 'defaultTarget' | 'personPick'>

/** A person's queued card whose target picks an agent or model, as its immediate send would;
 *  agent mail never counts. */
export function queuedCardPickedByPerson(
  card: {
    body: { from?: { kind: string } }
  } & PickFields,
  provider: string | undefined
): boolean {
  // What admission recorded wins; only an older card without it is judged against today's agent.
  return (
    card.body.from?.kind !== 'agent' &&
    card.targetSelection !== undefined &&
    card.defaultTarget !== true &&
    (card.personPick === true ||
      !isDefaultClientTarget({ origin: 'client', targetSelection: card.targetSelection }, provider))
  )
}

/** The target fields a card is queued with: whether its target is a pick is judged here, once,
 *  against the agent the chat runs now, since the chat may switch before the card is sent. */
export function queuedCardTargetFields(
  input: Pick<JournalSubmissionInput, 'origin' | 'targetSelection'>,
  provider: string | undefined
): PickFields {
  const { targetSelection } = input
  if (!targetSelection) {
    return {}
  }
  if (isDefaultClientTarget(input, provider)) {
    return { targetSelection, defaultTarget: true }
  }
  return {
    targetSelection,
    ...(input.origin === 'client' && provider !== undefined ? { personPick: true } : {})
  }
}

/** The target fields of a card made from a send that never reached its agent, so its Retry counts
 *  as the same pick or pin even after the chat switched. */
export function returnedCardTargetFields(
  send: Pick<JournalSubmissionInput, 'origin'> & PickFields
): PickFields {
  const { targetSelection } = send
  if (!targetSelection) {
    return {}
  }
  return {
    targetSelection,
    ...(send.defaultTarget
      ? { defaultTarget: true }
      : send.personPick || send.origin === 'client'
        ? { personPick: true }
        : {})
  }
}

/** A client's bare target naming the agent the chat already runs only pins it; nobody picked it. */
export function isDefaultClientTarget(
  input: Pick<JournalSubmissionInput, 'origin' | 'targetSelection'>,
  provider: string | undefined
): boolean {
  const target = input.targetSelection
  return (
    input.origin === 'client' &&
    target !== undefined &&
    target.agent === provider &&
    Object.keys(target.options ?? {}).length === 0 &&
    target.permissionMode === undefined
  )
}

/** The submission a send admits: a target's own options replace the send's, a switch drops the
 *  send's options (they were the old agent's), and a default target is marked as no pick. */
export function targetSubmissionInput<T extends JournalSubmissionInput>(
  input: T,
  provider: string | undefined
): T {
  const target = input.targetSelection
  const switches = target !== undefined && provider !== undefined && target.agent !== provider
  const targetOpts = Object.keys(target?.options ?? {}).length ? target?.options : undefined
  const picked = isDefaultClientTarget(input, provider)
    ? { ...input, defaultTarget: true as const }
    : input
  return targetOpts
    ? { ...picked, options: targetOpts }
    : switches
      ? { ...picked, options: undefined }
      : picked
}

/** The target fields a submission keeps from its input. */
export function submissionPickFields(input: PickFields): PickFields {
  return {
    ...(input.targetSelection ? { targetSelection: input.targetSelection } : {}),
    ...(input.defaultTarget ? { defaultTarget: true } : {}),
    ...(input.personPick ? { personPick: true } : {})
  }
}

/** A client submission's target, marked as no pick when it only pins the agent the chat runs. */
export function clientTargetFields(
  targetSelection: JournalSubmissionInput['targetSelection'],
  provider: string | undefined,
  // The card's own target, before a retry added the chat's options to it.
  picked: JournalSubmissionInput['targetSelection'] = targetSelection,
  // What the card's target was when it was queued, where that is known.
  queuedAs?: 'pin' | 'pick'
): Pick<JournalSubmissionInput, 'targetSelection' | 'defaultTarget'> {
  if (!targetSelection) {
    return {}
  }
  const pins =
    picked !== undefined &&
    (queuedAs === 'pin' ||
      (queuedAs !== 'pick' &&
        isDefaultClientTarget({ origin: 'client', targetSelection: picked }, provider)))
  return { targetSelection, ...(pins ? { defaultTarget: true } : {}) }
}

type PickRun = {
  cards: readonly Parameters<typeof queuedCardPickedByPerson>[0][]
  targetSelection?: JournalSubmissionInput['targetSelection']
}

/** A bare target naming the agent the chat runs only pins it, as on an immediate send; but a
 *  batch counts as picked when any of its cards picked, as that card's own send would. */
export function batchTargetFields(
  run: PickRun,
  picksApply: boolean,
  provider: string | undefined
): Pick<JournalSubmissionInput, 'targetSelection' | 'defaultTarget'> {
  // A card with no target neither picks nor pins, so it says nothing about the others.
  const targeted = run.cards.filter((card) => card.targetSelection !== undefined)
  const pinned = targeted.length > 0 && targeted.every((card) => card.defaultTarget === true)
  const picked = picksApply
    ? run.cards.find((card) => queuedCardPickedByPerson(card, provider))
    : undefined
  // The picked card joined the run on the same agent and options, so its target changes no send.
  return clientTargetFields(
    run.targetSelection ?? picked?.targetSelection,
    provider,
    run.targetSelection ?? picked?.targetSelection,
    picked ? 'pick' : pinned ? 'pin' : undefined
  )
}

/** `batchTargetFields` as the one card a split Send all leaves in the queue for a later run. */
export function splitCardTargetFields(
  run: PickRun,
  picksApply: boolean,
  provider: string | undefined
): PickFields {
  const fields = batchTargetFields(run, picksApply, provider)
  const picked = picksApply && run.cards.some((card) => queuedCardPickedByPerson(card, provider))
  return { ...fields, ...(fields.targetSelection && picked ? { personPick: true } : {}) }
}
