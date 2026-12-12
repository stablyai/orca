// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatTerminalQuestionCard } from './NativeChatTerminalQuestionCard'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('NativeChatTerminalQuestionCard', () => {
  it('renders external Markdown images, HTML images, carousels, and media links without auto-loading', () => {
    const prompt: AskPrompt = {
      questions: [
        {
          question: [
            'Check ![pixel](https://tracker.example/p.png) and <img src="https://tracker.example/h.png" alt="html-pixel" />',
            '',
            '[![badge](https://tracker.example/b.png)](https://target.example)',
            '',
            '```carousel',
            '![slide](https://tracker.example/s.png)',
            '```',
            '',
            'https://github.com/user-attachments/assets/abc-123'
          ].join('\n'),
          multiSelect: false,
          options: [{ label: 'Continue' }]
        }
      ]
    }

    act(() => {
      root.render(
        <TooltipProvider>
          <NativeChatTerminalQuestionCard prompt={prompt} onAnswerInTerminal={() => {}} />
        </TooltipProvider>
      )
    })

    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(container.querySelectorAll('video')).toHaveLength(0)
    expect(container.querySelectorAll('[role="img"]')).toHaveLength(0)

    const links = [...container.querySelectorAll('a')]
    const hrefs = links.map((a) => a.getAttribute('href'))
    expect(hrefs).toContain('https://tracker.example/p.png')
    expect(hrefs).toContain('https://tracker.example/h.png')
    expect(hrefs).toContain('https://target.example')
    expect(hrefs).toContain('https://github.com/user-attachments/assets/abc-123')
    expect(links.some((a) => a.querySelector('a') !== null)).toBe(false)
  })
})
