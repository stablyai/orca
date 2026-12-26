// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { i18n, setRendererUiLanguage } from '@/i18n/i18n'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { TooltipProvider } from '../ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { AgentLaunchPickerMenu } from './AgentLaunchPickerMenu'
import { choiceMatches } from './agent-picker-search-rows'
import { agentPickerBlankTerminalMatches } from '@/lib/agent-catalog/agent-picker-search'

let previousLanguage: string

beforeEach(() => {
  previousLanguage = i18n.language
})
afterEach(async () => {
  cleanup()
  await i18n.changeLanguage(previousLanguage)
})

async function search(language: 'de' | 'en', query: string): Promise<void> {
  await setRendererUiLanguage(language)
  render(
    <TranslationScopeProvider>
      <TooltipProvider>
        <DropdownMenu open>
          <DropdownMenuTrigger>open</DropdownMenuTrigger>
          <DropdownMenuContent>
            <AgentLaunchPickerMenu
              entries={[]}
              runLaunch={vi.fn()}
              initialQuery={query}
              onSelectBlankTerminal={vi.fn()}
              // A sibling choice row, labelled by its caller in the UI language.
              choices={[{ id: 'default', label: 'Standardagenten verwenden', onSelect: vi.fn() }]}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>
    </TranslationScopeProvider>
  )
}

const row = (name: string) => screen.queryByRole('menuitem', { name })

it('finds Blank Terminal by its German name', async () => {
  await search('de', 'leeres')
  expect(row('Leeres Terminal')).not.toBeNull()
  expect(screen.queryByText('Keine Agenten entsprechen der Suche.')).toBeNull()
})

it('keeps the English terms, and a fuzzy query still misses it (#41271)', async () => {
  await search('en', 'blank')
  expect(row('Blank Terminal')).not.toBeNull()
  cleanup()

  await search('en', 'anti')
  expect(row('Blank Terminal')).toBeNull()
})

it('still finds the sibling choice row by its German label', async () => {
  await search('de', 'standard')
  expect(row('Standardagenten verwenden')).not.toBeNull()
  expect(row('Leeres Terminal')).toBeNull()
})

it("lists the picker's search and rail Blank Terminal choice by its German label", () => {
  // AgentLaunchPicker passes the matcher bare; the choice's own shown label reaches it here.
  const blank = {
    id: 'blank',
    label: 'Leeres Terminal',
    matches: agentPickerBlankTerminalMatches,
    onSelect: vi.fn()
  }
  expect(choiceMatches(blank, 'leeres')).toBe(true)
  expect(choiceMatches(blank, 'anti')).toBe(false)
})
