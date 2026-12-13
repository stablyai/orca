import { translate } from '@/i18n/i18n'
import { useCloudChatHoldHint } from '../../agent-sign-in-strip/use-cloud-chat-hold-hint'
import { structuredCloudHoldKey } from '@/lib/orca-cloud/cloud-structured-launch-hold'
import { useCloudChatSendBlock } from '../../agent-sign-in-strip/use-cloud-chat-running-strip'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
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
  props: Pick<
    NativeChatStructuredViewProps,
    'target' | 'agent' | 'isVisible' | 'sessionId' | 'tabId'
  >,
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
  /** Typing stays open; the empty field says why Send is held. */
  heldHint: string | undefined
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
    sessionActive && installAgent === props.agent
  )
  // An Orca Cloud launch held on the chat's strip has no agent to send to yet.
  const cloudHoldKey = structuredCloudHoldKey(props.sessionId)
  const cloudHoldHint = useCloudChatHoldHint(cloudHoldKey, '')
  // While its Orca Cloud account is expired, the chat takes typing but holds Send (draft kept).
  const cloudSendBlock = useCloudChatSendBlock({
    tabId: props.tabId,
    statusKey: chatPaneKey(props.sessionId),
    holdKey: cloudHoldKey,
    agent: props.agent
  })
  const unavailableHint =
    cloudHoldHint ??
    (slot.kind === 'install'
      ? managedRuntimeInstallCard(slot.state, agentLabel, slot.layout, undefined, t).title
      : undefined)
  return {
    agent: installAgent,
    agentLabel,
    slot,
    signIn,
    sendBlockedReason:
      unavailableHint ?? cloudSendBlock ?? installSlotSendBlockedReason(slot, agentLabel, t),
    unavailableHint,
    heldHint: unavailableHint === undefined ? cloudSendBlock : undefined,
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
  const strip = props.inCard ? null : slot.kind === 'install' && slot.layout === 'strip' ? (
    <NativeChatInstallStrip slot={slot} agentLabel={agentLabel} />
  ) : signIn ? (
    <NativeChatSignInStrip state={signIn} agentLabel={agentLabel} />
  ) : null
  if (!strip) {
    return null
  }
  return (
    <div className="min-h-0 shrink overflow-hidden bg-chat-pane">
      <div className="mx-auto w-full max-w-(--chat-content-max-width) px-3 pt-2 pb-1 sm:px-4">
        {strip}
      </div>
    </div>
  )
}
