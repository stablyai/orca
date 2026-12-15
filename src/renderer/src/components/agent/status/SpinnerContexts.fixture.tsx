import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BotAvatarTile } from '@/components/bots/BotAvatar'
import { BotPreviewEdge, BotPreviewWorkingRing } from '@/components/bots/bot-preview-indicators'
import { PREVIEW_TRACK_HEIGHT } from '@/components/bots/use-bot-preview-scroll'
import { NativeChatTurnActivityLine } from '@/components/native-chat/messages/reasoning/NativeChatTurnActivityLine'

// Temporary audit sheet: the working marks that have no context fixture of their own, in their real parts.

const FACES = ['Ada', 'Bo', 'Cy', 'Di', 'Ed', 'Fi']

// M (edge) and F (face ring): the folded Bots strip, a hidden bot working past the right edge.
export const botStripEdge = defineFixture({
  width: 220,
  render: () => (
    <div className="bg-worktree-sidebar p-3">
      <div className="relative w-[150px]" style={{ height: PREVIEW_TRACK_HEIGHT }}>
        <div className="flex h-full items-center gap-1.5 overflow-hidden px-3">
          {FACES.map((name, index) => (
            <span
              key={name}
              className={
                index === 1
                  ? 'relative shrink-0 after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:shadow-[inset_0_0_0_1px_var(--color-worktree-sidebar)]'
                  : 'relative shrink-0'
              }
            >
              <BotAvatarTile
                src={null}
                fallback={name[0]}
                className="size-5 rounded-full bg-muted text-2xs"
              />
              {index === 1 ? <BotPreviewWorkingRing /> : null}
            </span>
          ))}
        </div>
        <BotPreviewEdge direction={1} count={3} attention={0} signal="working" onPage={() => {}} />
      </div>
    </div>
  )
})

// Q: the native chat turn line while the agent works.
export const chatTurnLine = defineFixture({
  width: 420,
  render: () => (
    <div className="flex flex-col gap-2 bg-chat-pane p-4">
      <NativeChatTurnActivityLine
        line={{
          thinking: true,
          stopping: false,
          activityText: null,
          waitingFor: null,
          reasoning: null
        }}
      />
      <NativeChatTurnActivityLine
        line={{
          thinking: false,
          stopping: false,
          activityText: 'Reading src/renderer/src/assets/main.css',
          waitingFor: null,
          reasoning: null
        }}
      />
    </div>
  )
})
