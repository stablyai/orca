// @vitest-environment jsdom
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotRowHostIcon } from './BotRow'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string, vars?: Record<string, string>) =>
    fallback.replace('{{host}}', vars?.host ?? '')
}))

describe('BotRowHostIcon', () => {
  it('renders an accessible server icon labelled with the paired host name', () => {
    render(
      <TooltipProvider>
        <BotRowHostIcon label="mac-mini" />
      </TooltipProvider>
    )

    const indicator = screen.getByRole('img', { name: 'Runs on mac-mini' })
    expect(indicator).toBeTruthy()
  })
})
