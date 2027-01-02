import { defineFixture } from '@/component-fixtures/component-fixture'
import type {
  NativeChatBlock,
  NativeChatToolCallBlock
} from '#shared/native-chat/native-chat-types'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '@/components/native-chat/appearance/native-chat-appearance-style'
import {
  NativeChatLiveStepScope,
  type NativeChatLiveStep
} from '@/components/native-chat/conversation/turns/NativeChatLiveClock'
import { NativeChatTurnActivityLine } from '@/components/native-chat/messages/reasoning/NativeChatTurnActivityLine'
import { NativeChatToolRun } from './NativeChatToolRun'

const NOW = Date.now()

const READ_ANALYTICS: NativeChatToolCallBlock = {
  type: 'tool-call',
  callId: 'call-1',
  name: 'read_file',
  state: 'completed',
  input: { path: '/workspace/app/apps/web/lib/analytics.ts' }
}

const READ_SITEMAP: NativeChatToolCallBlock = {
  type: 'tool-call',
  callId: 'call-2',
  name: 'read_file',
  state: 'completed',
  input: { path: '/workspace/app/apps/web/lib/sitemap.ts' }
}

const READ_LANDING_CSS: NativeChatToolCallBlock = {
  type: 'tool-call',
  callId: 'call-3',
  name: 'read_file',
  state: 'completed',
  input: { path: '/workspace/app/apps/web/components/landing/IntentLanding.module.css' }
}

const EXIT_PLAN_COMPLETED: NativeChatToolCallBlock = {
  type: 'tool-call',
  callId: 'call-4',
  name: 'exit_plan_mode',
  state: 'completed',
  input: {
    plan: 'Kick off Wave 2 (#689 unified conversion and thematic landing pages)\n\n- Audit existing landing routes\n- Update shared CTA tracking'
  }
}

const EXIT_PLAN_RUNNING: NativeChatToolCallBlock = {
  type: 'tool-call',
  callId: 'call-4',
  name: 'exit_plan_mode',
  state: 'running',
  input: {
    plan: 'Kick off Wave 2 (#689 unified conversion and thematic landing pages)\n\n- Audit existing landing routes\n- Update shared CTA tracking'
  }
}

function ToolRunStage({
  blocks,
  step,
  expandSignal,
  pauseSeconds
}: {
  blocks: NativeChatBlock[]
  step: NativeChatLiveStep
  expandSignal: boolean
  pauseSeconds: number
}): React.JSX.Element {
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <div
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} p-4`}
      style={nativeChatAppearanceStyle({ theme })}
    >
      <NativeChatLiveStepScope step={step}>
        <div className="flex flex-col gap-2">
          <NativeChatToolRun
            blocks={blocks}
            activeTurnIsWorking
            trailing
            expandSignal={expandSignal}
            disclosureId={expandSignal ? 'fixture-expanded' : 'fixture-collapsed'}
          />
          {pauseSeconds > 0 ? (
            <NativeChatTurnActivityLine
              line={{
                stopping: false,
                activityText: null,
                retry: null,
                waitingFor: null,
                reasoning: null,
                thinking: true,
                startedAt: NOW - pauseSeconds * 1000
              }}
            />
          ) : null}
        </div>
      </NativeChatLiveStepScope>
    </div>
  )
}

export const collapsedThinkingPause = defineFixture({
  width: 680,
  render: () => (
    <ToolRunStage
      blocks={[READ_ANALYTICS, READ_SITEMAP, READ_LANDING_CSS]}
      expandSignal={false}
      pauseSeconds={52}
      step={{
        call: undefined,
        pause: { call: READ_LANDING_CSS, startedAt: NOW - 52_000 },
        startedAt: NOW - 52_000,
        shownPauses: new Map()
      }}
    />
  )
})

export const expandedExitPlanModePause = defineFixture({
  width: 680,
  render: () => (
    <ToolRunStage
      blocks={[READ_ANALYTICS, READ_SITEMAP, READ_LANDING_CSS, EXIT_PLAN_COMPLETED]}
      expandSignal
      pauseSeconds={33}
      step={{
        call: undefined,
        pause: { call: EXIT_PLAN_COMPLETED, startedAt: NOW - 33_000 },
        startedAt: NOW - 33_000,
        shownPauses: new Map()
      }}
    />
  )
})

export const runningExitPlanMode = defineFixture({
  width: 680,
  render: () => (
    <ToolRunStage
      blocks={[READ_ANALYTICS, READ_SITEMAP, EXIT_PLAN_RUNNING]}
      expandSignal={false}
      pauseSeconds={0}
      step={{
        call: EXIT_PLAN_RUNNING,
        startedAt: NOW - 4_000,
        shownPauses: new Map()
      }}
    />
  )
})
