import { ArrowUp, Mic } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatComposerGoalChip } from './NativeChatComposerGoalChip'
import {
  NativeChatComposerToolbar,
  type NativeChatComposerControl
} from './NativeChatComposerToolbar'

const mic = (
  <Button type="button" variant="ghost" size="icon-xs" aria-label="Dictation">
    <Mic className="size-4" />
  </Button>
)
const send = (
  <Button type="button" size="icon-xs" aria-label="Send">
    <ArrowUp className="size-4" />
  </Button>
)
const goal: NativeChatComposerControl = {
  id: 'goal',
  priority: 4,
  content: <NativeChatComposerGoalChip onExit={() => {}} />
}
const dictation: NativeChatComposerControl = { id: 'dictation', priority: 2, content: mic }

const openMore = async (frame: HTMLElement): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 100))
  frame.querySelector<HTMLButtonElement>('button[aria-label="More chat controls"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 100))
}

export const narrowDictationOnly = defineFixture({
  width: 110,
  render: () => <NativeChatComposerToolbar left={[]} right={[dictation]} primary={send} />,
  interact: openMore
})

export const narrowGoalAndDictation = defineFixture({
  width: 110,
  render: () => <NativeChatComposerToolbar left={[goal]} right={[dictation]} primary={send} />,
  interact: openMore
})
