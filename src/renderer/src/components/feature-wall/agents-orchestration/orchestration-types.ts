import { translate } from '@/i18n/i18n'

export const BUBBLE_FLIGHT_MS = 1600
export const BUBBLE_LAND_MS = BUBBLE_FLIGHT_MS + 360
export const BUBBLE_GAP_MS = 3400
export const ORCHESTRATION_CLI_COMMAND_TIMINGS_MS = [250, 2500, 5200, 8600] as const
export const ORCHESTRATION_CLI_COMMAND_LOOP_MS = 12800

export type AgentKey = 'coord-claude' | 'child-codex' | 'child-claude'

export type Beat = {
  from: AgentKey
  to: AgentKey
  recipientMsg?: string
  coordMsg?: string
  // Mark the sender done on departure, when it reports back to the orchestrator.
  senderFinishes?: boolean
}

// Getters read the active UI language when animation beats and resets run.
export const PHASE1_BEATS: readonly Beat[] = [
  {
    from: 'coord-claude',
    to: 'child-codex',
    get recipientMsg() {
      return translate(
        'auto.components.feature.wall.agents.orchestration.beat1',
        'Adding the email_verified column…'
      )
    }
  },
  {
    from: 'coord-claude',
    to: 'child-claude',
    get recipientMsg() {
      return translate(
        'auto.components.feature.wall.agents.orchestration.beat2',
        'Wiring withSession middleware…'
      )
    }
  },
  {
    from: 'child-codex',
    to: 'coord-claude',
    get coordMsg() {
      return translate('auto.components.feature.wall.agents.orchestration.beat3', 'PR 1/2 ready')
    },
    senderFinishes: true
  },
  {
    from: 'child-claude',
    to: 'coord-claude',
    get coordMsg() {
      return translate('auto.components.feature.wall.agents.orchestration.beat4', 'PR 2/2 ready')
    },
    senderFinishes: true
  }
]

export type AgentRowState = 'working' | 'done'

export type RowState = Record<AgentKey, AgentRowState>
export type RowMessages = Record<AgentKey, string>
export type RowFlash = Partial<Record<AgentKey, number>>
export type RowPending = Partial<Record<AgentKey, boolean>>

export const INITIAL_ROW_STATE: RowState = {
  'coord-claude': 'working',
  'child-codex': 'working',
  'child-claude': 'working'
}

export const INITIAL_ROW_MESSAGES: RowMessages = {
  get 'coord-claude'() {
    return translate(
      'auto.components.feature.wall.agents.orchestration.coordInitial',
      'Splitting auth rewrite into 2 PRs…'
    )
  },
  get 'child-codex'() {
    return translate(
      'auto.components.feature.wall.agents.orchestration.codexInitial',
      'Writing the users table migration…'
    )
  },
  get 'child-claude'() {
    return translate(
      'auto.components.feature.wall.agents.orchestration.claudeInitial',
      'Sketching withSession middleware…'
    )
  }
}
