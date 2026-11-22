// "Share a copy" of a cloud bot: what it's told to do and how it works, and nothing it was given.
// Only name, instructions, harness, budgets, publish policy and check command leave; never the repo,
// installation, environment, payer or secrets, network hosts, routes, grants or login holder.
// The file is a bot package (v1) with a `cloudTemplate` section that older builds ignore.
// Types only: the package module reaches Node-only code, so the renderer builds the manifest itself
// and the test parses it with the real schema.
import { createContext } from 'react'
import type { BotPackageV1 } from '../../../../shared/bots/bot-package'
import {
  PolicyBudgets,
  PolicyHarness,
  type PolicyInput
} from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import type { GetBotResponse } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { publishDraftOf, type CloudBotPublishDraft } from './cloud-bot-publish-policy'

export type CloudBotTemplate = {
  name: string
  instructions: string
  harness: PolicyInput['harness']
  budgets: PolicyInput['budgets']
  /** No standing merge: that needs the new repo's own setup check and a repo admin. */
  publish: CloudBotPublishDraft
  checkCommand?: string
}

/** Same as BOT_PACKAGE_PURPOSE_MAX, which this module can't import at runtime. */
const PURPOSE_MAX = 200

export type CloudBotTemplateFile = BotPackageV1 & {
  cloudTemplate: Omit<CloudBotTemplate, 'name'> & { v: 1 }
}

/** Around a New bot dialog opened from Share a copy: it starts on Orca Cloud with these settings. */
export const CloudBotTemplateContext = createContext<CloudBotTemplate | null>(null)

const DEFAULT_HARNESS: PolicyInput['harness'] = { agent: 'claude', model: 'opus' }

export function cloudBotTemplate(bot: Pick<GetBotResponse, 'bot' | 'policy'>): CloudBotTemplate {
  const { harness, budgets, publish, checkCommand, instructions } = bot.policy
  const parsedHarness = PolicyHarness.safeParse({
    agent: harness.agent,
    model: harness.model,
    ...(harness.effort ? { effort: harness.effort } : {})
  })
  // USD caps only bind a team key, and the copy runs on its creator's own login.
  const parsedBudgets = PolicyBudgets.parse({
    runMaxComputeMin: budgets.runMaxComputeMin,
    maxConcurrentWorkers: budgets.maxConcurrentWorkers,
    maxTasksPerRun: budgets.maxTasksPerRun
  })
  return {
    name: bot.bot.name,
    instructions,
    harness: parsedHarness.success ? parsedHarness.data : DEFAULT_HARNESS,
    budgets: parsedBudgets,
    publish: { ...publishDraftOf(publish), merge: false },
    ...(checkCommand ? { checkCommand } : {})
  }
}

function purposeOf(instructions: string): string {
  const first = instructions
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find(Boolean)
  if (!first) {
    return ''
  }
  return first.length > PURPOSE_MAX ? `${first.slice(0, PURPOSE_MAX - 1).trimEnd()}…` : first
}

export function cloudBotTemplateFile(template: CloudBotTemplate): CloudBotTemplateFile {
  const { name, ...rest } = template
  const manifest: BotPackageV1 = {
    schemaVersion: 1,
    name,
    purpose: purposeOf(template.instructions),
    agentHint: template.harness.agent,
    skills: [],
    tools: [],
    // It works in a GitHub repo; which one is the recipient's choice.
    connectors: [{ kind: 'github' }],
    schedules: [],
    eventSuggestions: [],
    memory: []
  }
  return { ...manifest, cloudTemplate: { v: 1, ...rest } }
}

/** A file name from the bot's name, safe on every platform. */
export function cloudBotTemplateFileName(name: string): string {
  const base =
    name
      .replace(/[/\\:*?"<>|]/g, '_')
      .trim()
      .slice(0, 80) || 'bot'
  return `${base}.orca-bot.json`
}
