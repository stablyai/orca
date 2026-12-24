import { describe, expect, it } from 'vitest'
import type { KeptAcpAdoptedPrompt } from '../../process/acp-structured-connection'
import { bindKeptAcpPrompts } from './acp-kept-prompt-binding'

const named = new Map<KeptAcpAdoptedPrompt, string>()
const prompt = (name: string, whole: boolean): KeptAcpAdoptedPrompt => {
  const entry: KeptAcpAdoptedPrompt = {
    whole,
    answered: () => Promise.resolve({ stopReason: 'end_turn' })
  }
  named.set(entry, name)
  return entry
}
const names = (bound: (KeptAcpAdoptedPrompt | undefined)[]) =>
  bound.map((entry) => (entry ? named.get(entry) : undefined))

describe('bindKeptAcpPrompts', () => {
  it('binds every send to its own prompt, newest to newest', () => {
    const kept = [prompt('a', false), prompt('s1', true), prompt('s2', true)]
    const bound = bindKeptAcpPrompts(3, kept)
    expect(names(bound)).toEqual(['a', 's1', 's2'])
    // A replay cut inside the active prompt is read from that prompt, not from a later one.
    expect(bound[0]?.whole).toBe(false)
  })

  it('leaves the oldest sends unbound when the agent lists fewer prompts', () => {
    expect(names(bindKeptAcpPrompts(3, [prompt('s2', true)]))).toEqual([undefined, undefined, 's2'])
  })

  it('takes the newest prompts when the agent lists more than the sends', () => {
    const kept = [prompt('old', true), prompt('a', true), prompt('s1', false)]
    expect(names(bindKeptAcpPrompts(2, kept))).toEqual(['a', 's1'])
    expect(names(bindKeptAcpPrompts(1, kept))).toEqual(['s1'])
  })
})
