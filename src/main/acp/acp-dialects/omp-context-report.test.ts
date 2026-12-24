import { expect, it } from 'vitest'
import { readOmpContextReport } from './omp-context-report'

// Captured from OMP 19.7.0 with its snapcompact settings on.
const CURRENT = [
  'Context window: 200000 tokens (11% used)',
  '  System prompt    [░░░░░░░░░░░░░░░░░░░░░░░░] 1%  2883 tokens',
  '  System tools     [█░░░░░░░░░░░░░░░░░░░░░░░] 3%  5864 tokens',
  '  System context   [░░░░░░░░░░░░░░░░░░░░░░░░] 0%  884 tokens',
  '  Instruction files [░░░░░░░░░░░░░░░░░░░░░░░░] 0%  61 tokens',
  '  Messages         [██░░░░░░░░░░░░░░░░░░░░░░] 6%  12808 tokens',
  '  Auto-compact buf [████░░░░░░░░░░░░░░░░░░░░] 15%  30000 tokens',
  '  Free             [██████████████████░░░░░░] 74%  147500 tokens',
  'Snapcompact (estimated wire savings):',
  '  System prompt: stays text (no net savings)',
  '  Tool results: none imaged (0 in history)'
].join('\n')

// Captured from OMP 17.0.5, which colors the bars.
const COLORED = [
  'Context window: 200000 tokens (15% used)',
  '  System prompt    [\u001b[1m\u001b[38;5;39m█░░░\u001b[22m\u001b[39m\u001b[38;5;248m░░\u001b[39m\u001b[38;5;243m░░░░░░░░░░░░░░░░░░\u001b[39m] 3%  6858 tokens',
  '  System tools     [\u001b[1m\u001b[38;5;39m█░░░\u001b[22m\u001b[39m\u001b[38;5;248m░░\u001b[39m\u001b[38;5;243m░░░░░░░░░░░░░░░░░░\u001b[39m] 4%  8372 tokens',
  '  System context   [\u001b[1m\u001b[38;5;39m░░░░\u001b[22m\u001b[39m\u001b[38;5;248m░░\u001b[39m\u001b[38;5;243m░░░░░░░░░░░░░░░░░░\u001b[39m] 0%  329 tokens',
  '  Messages         [\u001b[1m\u001b[38;5;39m██░░\u001b[22m\u001b[39m\u001b[38;5;248m░░\u001b[39m\u001b[38;5;243m░░░░░░░░░░░░░░░░░░\u001b[39m] 7%  14941 tokens',
  '  Auto-compact buf [\u001b[1m\u001b[38;5;39m████\u001b[22m\u001b[39m\u001b[38;5;248m░░\u001b[39m\u001b[38;5;243m░░░░░░░░░░░░░░░░░░\u001b[39m] 15%  30000 tokens',
  '  Free             [\u001b[1m\u001b[38;5;39m████\u001b[22m\u001b[39m\u001b[38;5;248m██\u001b[39m\u001b[38;5;243m███████████░░░░░░░\u001b[39m] 70%  139500 tokens'
].join('\n')

it('reads the categories up to the savings lines, with the unused rows under their card names', () => {
  expect(readOmpContextReport(CURRENT)).toEqual({
    usedTokens: 22500,
    windowTokens: 200000,
    percentage: 11,
    categories: [
      { name: 'System prompt', tokens: 2883 },
      { name: 'System tools', tokens: 5864 },
      { name: 'System context', tokens: 884 },
      { name: 'Instruction files', tokens: 61 },
      { name: 'Messages', tokens: 12808 },
      { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 30000 },
      { id: 'free_space', name: 'Free space', tokens: 147500 }
    ]
  })
})

it('reads a report whose bars are colored', () => {
  expect(readOmpContextReport(COLORED)).toEqual({
    usedTokens: 30500,
    windowTokens: 200000,
    percentage: 15,
    categories: [
      { name: 'System prompt', tokens: 6858 },
      { name: 'System tools', tokens: 8372 },
      { name: 'System context', tokens: 329 },
      { name: 'Messages', tokens: 14941 },
      { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 30000 },
      { id: 'free_space', name: 'Free space', tokens: 139500 }
    ]
  })
})

it('refuses a reply it cannot read whole, so the card keeps the plain total', () => {
  // OMP's own fallback when its breakdown fails.
  expect(readOmpContextReport('Context\nWindow: 200000\nUsed: 22500')).toBeNull()
  expect(readOmpContextReport(CURRENT.replace('6%  12808 tokens', '6.4%  12.8k tokens'))).toBeNull()
})
