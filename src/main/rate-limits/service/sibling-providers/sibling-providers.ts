import { CopilotUsage } from './copilot-usage'
import { CursorUsage } from './cursor-usage'
import { DeepSeekUsage } from './deepseek-usage'
import { GrokUsage } from './grok-usage'
import { KimiUsage } from './kimi-usage'
import { MiniMaxUsage } from './minimax-usage'
import { OllamaUsage } from './ollama-usage'
import { OpenCodeGoUsage } from './opencode-go-usage'
import type { SiblingProviderHost } from './sibling-provider-host'
import { ZcodeUsage } from './zcode-usage'

export type SiblingProviders = ReturnType<typeof createSiblingProviders>

/** The providers read on the shared queue that have one account each. */
export function createSiblingProviders(host: SiblingProviderHost) {
  return {
    cursor: new CursorUsage(host),
    copilot: new CopilotUsage(host),
    deepSeek: new DeepSeekUsage(host),
    grok: new GrokUsage(host),
    kimi: new KimiUsage(host),
    miniMax: new MiniMaxUsage(host),
    ollama: new OllamaUsage(host),
    openCodeGo: new OpenCodeGoUsage(host),
    zcode: new ZcodeUsage(host)
  }
}
