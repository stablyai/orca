import { useEffect, useLayoutEffect, useState } from 'react'
import { isBotGroupMemberSession } from '../../../../../shared/bots/groups/bot-group'
import { Collapse } from '@/components/ui/collapse'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  managedRuntimeInstallCard,
  type ManagedRuntimeInstallLayout
} from '@/components/managed-runtime/managed-runtime-install-card'
import {
  useManagedRuntimeInstall,
  type ManagedRuntimeInstallObservation
} from '@/runtime/hosts/installation/use-managed-runtime-install'
import type { ManagedRuntimeInstallState } from '../../../../../shared/agent-launch/installation/managed-runtime-install'
import { NativeChatInstallStrip } from './NativeChatInstallStrip'
import {
  dismissAntigravityChatSignInStrip,
  NativeChatSignInStrip,
  useAntigravityChatSignInStrip,
  type NativeChatSignInStripState
} from './NativeChatSignInStrip'
import { useStructuredAgentSessionOwnLogin } from '../session/status/structured-agent-session-status-hooks'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import type { NativeChatAntigravityAuthTarget } from '../antigravity-auth/native-chat-antigravity-auth'
import type { NativeChatHarnessSwitchControl } from '../session/options/structured/use-native-chat-harness-switch'

export type NativeChatInstallSlotState =
  | { kind: 'none' }
  /** The first status read is out: the composer stays, its sends held until the host answers. */
  | { kind: 'reserved' }
  | {
      kind: 'install'
      observation: Extract<ManagedRuntimeInstallObservation, { kind: 'active' }>
      state: ManagedRuntimeInstallState
      layout: ManagedRuntimeInstallLayout
    }

export type NativeChatInstallSlotInstall = Extract<NativeChatInstallSlotState, { kind: 'install' }>

const NONE: NativeChatInstallSlotState = { kind: 'none' }
const RESERVED: NativeChatInstallSlotState = { kind: 'reserved' }

/** Reserve unknown readiness with an editable composer and held sends; missing runtimes show installation, while read failures leave it alone. */
export function useNativeChatInstallSlot(
  props: Pick<NativeChatStructuredViewProps, 'target' | 'agent' | 'isVisible' | 'sessionId'>,
  layout: ManagedRuntimeInstallLayout,
  sessionActive: boolean,
  /** The gate follows a pick for the next message, so its send can carry the switch. */
  harnessSwitch: Pick<NativeChatHarnessSwitchControl, 'pendingSwitch'> | null
): {
  /** The agent the slot is about: the pick when there is one, else the chat's own. */
  agent: string
  agentLabel: string
  slot: NativeChatInstallSlotState
  signIn: NativeChatSignInStripState | null
  sendBlockedReason: string | null
  unavailableHint: string | undefined
  /** How Antigravity signs in on its host when the chat runs it or picked it; null otherwise. */
  antigravityAuth: NativeChatAntigravityAuthTarget | null
} {
  const t = useTranslate()
  const ownLogin = useStructuredAgentSessionOwnLogin(props.sessionId, props.target)
  const installAgent = harnessSwitch?.pendingSwitch?.agent ?? props.agent
  const agentLabel = structuredAgentLabel(installAgent)
  const observation = useManagedRuntimeInstall(props.target, installAgent, props.isVisible)
  const slot = nativeChatInstallSlotState(observation, layout)
  // The chat's own Antigravity keeps its auth chip and recovery rows while another agent is picked.
  const antigravity =
    (props.agent === 'antigravity' || installAgent === 'antigravity') && props.isVisible
  // Advisory, as the host's other verdicts: a login agy gets elsewhere isn't seen at once.
  const signIn = useAntigravityChatSignInStrip(
    installAgent === 'antigravity' && props.isVisible && slot.kind === 'none' ? props.target : null,
    installAgent,
    // The running session is the chat's own agent; it doesn't vouch for a picked one.
    sessionActive && installAgent === props.agent,
    { dismissible: true }
  )
  const unavailableHint =
    slot.kind === 'install'
      ? managedRuntimeInstallCard(slot.state, agentLabel, slot.layout, undefined, t).title
      : undefined
  return {
    agent: installAgent,
    agentLabel,
    slot,
    signIn,
    sendBlockedReason: unavailableHint ?? installSlotSendBlockedReason(slot, agentLabel, t),
    unavailableHint:
      unavailableHint ??
      (isBotGroupMemberSession(props.sessionId)
        ? t('components.native-chat.groupMember.sendInRoom', 'Send messages in the group chat.')
        : undefined),
    antigravityAuth: antigravity ? { host: props.target, ownLogin } : null
  }
}

/** An agent Orca downloads needs an install until the host reports one. */
export function nativeChatInstallSlotState(
  observation: ManagedRuntimeInstallObservation,
  layout: ManagedRuntimeInstallLayout
): NativeChatInstallSlotState {
  if (observation.kind === 'inactive') {
    return NONE
  }
  if (observation.kind === 'pending') {
    return RESERVED
  }
  const { snapshot } = observation
  if (snapshot.kind === 'readFailed') {
    return NONE
  }
  if (snapshot.kind === 'unknown') {
    return RESERVED
  }
  return snapshot.state.source === null
    ? { kind: 'install', observation, state: snapshot.state, layout }
    : NONE
}

/** Send stays held until the host says it can run this agent. */
function installSlotSendBlockedReason(
  slot: NativeChatInstallSlotState,
  agentLabel: string,
  t: Translate = translate
): string | null {
  return slot.kind === 'none'
    ? null
    : t(
        'components.native-chat.install.checking',
        'Checking whether {{agent}} is ready on this host…',
        { agent: agentLabel }
      )
}

type ActiveInstallStrip =
  | { kind: 'install'; slot: NativeChatInstallSlotInstall; agentLabel: string }
  | { kind: 'signIn'; state: NativeChatSignInStripState; agentLabel: string }

function sameActiveStrip(a: ActiveInstallStrip | null, b: ActiveInstallStrip | null): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.kind !== b.kind || a.agentLabel !== b.agentLabel) {
    return false
  }
  return a.kind === 'install' && b.kind === 'install'
    ? a.slot === b.slot
    : a.kind === 'signIn' && b.kind === 'signIn' && a.state === b.state
}

/** Setup stays reachable whenever the empty pane is not showing the hero. */
export function NativeChatInstallSlot(props: {
  install: {
    slot: NativeChatInstallSlotState
    signIn: NativeChatSignInStripState | null
    agentLabel: string
  }
  /** A new bot's setup card offers the install and the sign-in itself. */
  inCard?: boolean
}): React.JSX.Element | null {
  const { slot, signIn, agentLabel } = props.install
  const active: ActiveInstallStrip | null = props.inCard
    ? null
    : slot.kind === 'install' && slot.layout === 'strip'
      ? { kind: 'install', slot, agentLabel }
      : signIn
        ? { kind: 'signIn', state: signIn, agentLabel }
        : null
  const [stripState, setStripState] = useState<{
    shown: ActiveInstallStrip | null
    present: boolean
    animateArrival: boolean
  }>(() => ({
    shown: active,
    present: active !== null,
    animateArrival: false
  }))
  if (active !== null && (!stripState.present || !sameActiveStrip(stripState.shown, active))) {
    setStripState({
      shown: active,
      present: true,
      animateArrival: !stripState.present ? true : stripState.animateArrival
    })
  }
  const closing = stripState.present && active === null
  const finishClose = (): void =>
    setStripState((prev) =>
      prev.present ? { shown: null, present: false, animateArrival: false } : prev
    )

  // Return null while idle so the tray stack remains the composer's direct sibling.
  if (!stripState.present || !stripState.shown) {
    return null
  }
  return (
    <InstallSlotCollapse
      open={active !== null}
      animateOnMount={stripState.animateArrival}
      closing={closing}
      onCloseEnd={finishClose}
      shown={stripState.shown}
    />
  )
}

function InstallSlotCollapse({
  open,
  animateOnMount,
  closing,
  onCloseEnd,
  shown
}: {
  open: boolean
  animateOnMount: boolean
  closing: boolean
  onCloseEnd: () => void
  shown: ActiveInstallStrip
}): React.JSX.Element {
  const [ready, setReady] = useState(!animateOnMount)
  useLayoutEffect(() => {
    if (!ready) {
      setReady(true)
    }
  }, [ready])
  useEffect(() => {
    if (!closing) {
      return
    }
    const timer = window.setTimeout(onCloseEnd, 220)
    return () => window.clearTimeout(timer)
  }, [closing, onCloseEnd])
  return (
    <div
      className="min-h-0 shrink bg-chat-pane"
      onAnimationEnd={
        closing
          ? (event) => {
              if (event.animationName === 'collapsible-up') {
                onCloseEnd()
              }
            }
          : undefined
      }
    >
      <Collapse open={open && ready}>
        <div className="mx-auto w-full max-w-(--chat-content-max-width) px-3 pt-2 pb-1 sm:px-4">
          {shown.kind === 'install' ? (
            <NativeChatInstallStrip slot={shown.slot} agentLabel={shown.agentLabel} />
          ) : (
            <NativeChatSignInStrip
              state={shown.state}
              agentLabel={shown.agentLabel}
              onDismiss={() => dismissAntigravityChatSignInStrip(shown.state)}
            />
          )}
        </div>
      </Collapse>
    </div>
  )
}
