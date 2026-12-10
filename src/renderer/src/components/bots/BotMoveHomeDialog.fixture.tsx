import { defineFixture } from '../../component-fixtures/component-fixture'
import { Dialog } from '@/components/ui/dialog'
import { BotMoveHomeDialog } from './BotMoveHomeDialog'

function form(width: number, recovery = false, error: string | null = null) {
  return defineFixture({
    width,
    render: () => (
      <div className="h-[700px] bg-background">
        <Dialog open>
          <BotMoveHomeDialog
            bot={{ paused: true, folder: 'before' }}
            folder="after"
            move={recovery ? { from: 'before', to: 'after', rollback: false } : null}
            busy={false}
            error={error}
            sleepStatus={null}
            onSleepChats={() => {}}
            onFolderChange={() => {}}
            onCancel={() => {}}
            onSubmit={() => {}}
          />
        </Dialog>
      </div>
    )
  })
}
export const desktop = form(1024)
export const mobile = form(390)
export const recovery = form(390, true)
export const refused = form(
  390,
  false,
  'Sleep this bot’s chats and wait for them to stop before moving its home.'
)
