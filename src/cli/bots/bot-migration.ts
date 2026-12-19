// `orca bot export` and `orca bot import`: Orca-to-Orca bot migration via file or paired server.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { BOT_AGENTS, isBotAgent, type BotAgent } from '../../shared/bot-types'
import {
  BotMigrationBundleV1Schema,
  parseMigrationByteSize,
  type BotMigrationBundleV1,
  type BotMigrationImportReport
} from '../../shared/bots/bot-migration-bundle'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot'

export type PairedSourceClientFactory = (
  userDataPath: string,
  server: string
) => Pick<RuntimeClient, 'call'>

const defaultPairedSourceClientFactory: PairedSourceClientFactory = (userDataPath, server) =>
  new RuntimeClient(userDataPath, undefined, null, server)

function isGzipBytes(bytes: Buffer): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
}

export function encodeMigrationBundleBytes(bundle: BotMigrationBundleV1, outPath: string): Buffer {
  const jsonBytes = Buffer.from(`${JSON.stringify(bundle, null, 2)}\n`, 'utf8')
  return outPath.toLowerCase().endsWith('.gz') ? gzipSync(jsonBytes) : jsonBytes
}

const MAX_BUNDLE_BYTES = 32 * 1024 * 1024

export function decodeMigrationBundleBytes(bytes: Buffer, label: string): BotMigrationBundleV1 {
  let text: string
  try {
    if (bytes.length > MAX_BUNDLE_BYTES) {
      throw new Error('too large')
    }
    text = (
      isGzipBytes(bytes) ? gunzipSync(bytes, { maxOutputLength: MAX_BUNDLE_BYTES }) : bytes
    ).toString('utf8')
  } catch {
    throw new RuntimeClientError('invalid_argument', `Could not decompress ${label}.`)
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(text)
  } catch {
    throw new RuntimeClientError('invalid_argument', `${label} is not valid JSON.`)
  }
  const validated = BotMigrationBundleV1Schema.safeParse(parsedJson)
  if (!validated.success) {
    const issue = validated.error.issues[0]
    throw new RuntimeClientError(
      'invalid_argument',
      `${label}: ${issue?.path.join('.') || 'bundle'}: ${issue?.message ?? 'invalid migration bundle'}`
    )
  }
  return validated.data
}

export function formatBotExportSummary(bundle: BotMigrationBundleV1, outPath: string): string {
  const portableAutomations = bundle.automations.filter((entry) => entry.portable).length
  const nonPortableAutomations = bundle.automations.length - portableAutomations
  const skills = [
    ...new Set(
      bundle.files.flatMap((file) =>
        file.path.startsWith('skills/') && file.path.split('/')[1] ? [file.path.split('/')[1]!] : []
      )
    )
  ]
  const lines = [
    `Exported bot "${bundle.bot.name}" (${bundle.bot.agent}) to ${outPath}`,
    `  Files: ${bundle.files.length} (${skills.length} skill${skills.length === 1 ? '' : 's'})`,
    `  MCP tools: ${bundle.tools.length}`,
    `  Automations: ${portableAutomations} portable${nonPortableAutomations > 0 ? `, ${nonPortableAutomations} non-portable` : ''}`,
    `  Open items: ${bundle.openItems.length}`
  ]
  if (bundle.bot.avatarImageBase64) {
    lines.push('  Avatar: custom image bundled')
  }
  if (bundle.bot.lookAround) {
    lines.push(
      `  Look Around: ${bundle.bot.lookAround.every} (${bundle.bot.lookAround.weekdaysOnly ? 'weekdays' : 'daily'}, was ${bundle.bot.lookAround.on ? 'on' : 'off'})`
    )
  }
  if (bundle.handoff) {
    const parts = [
      ...(bundle.handoff.homeChatTranscript
        ? [`transcript (${bundle.handoff.messageCount ?? 0} message(s))`]
        : []),
      ...(bundle.handoff.summary ? ['migration handoff summary'] : [])
    ]
    if (parts.length > 0) {
      lines.push(`  Handoff: ${parts.join(' + ')}`)
    }
  }
  if (bundle.secretsRequired.length > 0) {
    lines.push('  Secrets excluded (re-enter on target):')
    for (const secret of bundle.secretsRequired) {
      lines.push(`    - [${secret.scope}] ${secret.target}: ${secret.names.join(', ')}`)
    }
  }
  if (bundle.exportWarnings.length > 0) {
    lines.push('  Warnings:')
    for (const warning of bundle.exportWarnings) {
      lines.push(`    - [${warning.kind}] ${warning.name}: ${warning.reason}`)
    }
  }
  return lines.join('\n')
}

export function formatBotImportReport(report: BotMigrationImportReport): string {
  const header = report.dryRun
    ? `Dry run: would import bot "${report.bot.name}" (${report.bot.agent})`
    : `${report.reimported ? 'Re-imported' : 'Imported'} bot "${report.bot.name}" (${report.bot.agent})  id: ${report.bot.id}${report.bot.folder ? `  folder: ${report.bot.folder}` : ''}`
  const lines = [
    header,
    `  Files: ${report.migrated.files} (${report.migrated.memoryFiles} memory, ${report.migrated.skills.length} skill${report.migrated.skills.length === 1 ? '' : 's'}${report.migrated.skills.length > 0 ? `: ${report.migrated.skills.join(', ')}` : ''})`,
    `  MCP tools: ${report.migrated.tools.length}${report.migrated.tools.length > 0 ? ` (${report.migrated.tools.join(', ')})` : ''}`,
    ...(report.migrated.avatar ? [`  Avatar: ${report.migrated.avatar}`] : []),
    ...(report.migrated.lookAround
      ? [
          `  Look Around: ${report.migrated.lookAround.every} (${report.migrated.lookAround.weekdaysOnly ? 'weekdays' : 'daily'}) [paused]`
        ]
      : []),
    ...(report.migrated.handoff
      ? [
          `  Handoff: transcript=${report.migrated.handoff.transcriptArchived ? 'archived' : 'none'}, summary=${report.migrated.handoff.summaryWritten ? 'written' : 'none'}, home-chat=${
            report.migrated.handoff.postedToHomeChat
              ? 'posted'
              : (report.migrated.handoff.skippedReason ?? 'not posted')
          }`
        ]
      : []),
    `  Automations created: ${report.migrated.automations.length}${
      report.migrated.automations.length > 0
        ? ` (${report.migrated.automations.map((a) => `${a.name}${a.enabled ? '' : ' [paused]'}`).join(', ')})`
        : ''
    }`,
    `  Open items created: ${report.migrated.items.length}${
      report.migrated.items.length > 0
        ? ` (${report.migrated.items.reduce((sum, item) => sum + item.comments, 0)} comment(s))`
        : ''
    }`
  ]
  if (report.skipped.length > 0) {
    lines.push('  Could not be carried over:')
    for (const entry of report.skipped) {
      lines.push(`    - [${entry.kind}] ${entry.name}: ${entry.reason}`)
    }
  }
  if (report.secretsRequired.length > 0) {
    lines.push('  Secrets / connections to re-enter on target:')
    for (const secret of report.secretsRequired) {
      lines.push(
        `    - [${secret.scope}] ${secret.target}: ${secret.names.join(', ')}${secret.note ? ` (${secret.note})` : ''}`
      )
    }
  }
  if (report.warnings.length > 0) {
    lines.push('  Export warnings:')
    for (const warning of report.warnings) {
      lines.push(`    - [${warning.kind}] ${warning.name}: ${warning.reason}`)
    }
  }
  return lines.join('\n')
}

export function createBotMigrationHandlers(
  createPairedSourceClient: PairedSourceClientFactory = defaultPairedSourceClientFactory
): Record<string, CommandHandler> {
  return {
    'bot export': async ({ flags, cwd, client, json }) => {
      const bot = getRequiredStringFlag(flags, 'bot')
      const out = getRequiredStringFlag(flags, 'out')
      const maxFileSizeRaw = getOptionalStringFlag(flags, 'max-file-size')
      let maxFileBytes: number | undefined
      if (maxFileSizeRaw !== undefined) {
        const parsed = parseMigrationByteSize(maxFileSizeRaw)
        if (parsed === null) {
          throw new RuntimeClientError(
            'invalid_argument',
            `Invalid --max-file-size "${maxFileSizeRaw}". Use bytes or a unit suffix like 512kb or 2mb.`
          )
        }
        maxFileBytes = parsed
      }
      const resolvedOut = resolveCallerFilePath(out, cwd)
      const response = await callBots<{ bundle: BotMigrationBundleV1 }>(client, 'bots.export', {
        bot,
        ...(maxFileBytes !== undefined ? { maxFileBytes } : {})
      })
      const bundle = BotMigrationBundleV1Schema.parse(response.result.bundle)
      await mkdir(dirname(resolvedOut), { recursive: true })
      await writeFile(resolvedOut, encodeMigrationBundleBytes(bundle, resolvedOut))
      printResult(
        {
          ...response,
          result: {
            out: resolvedOut,
            bot: bundle.bot.name,
            agent: bundle.bot.agent,
            files: bundle.files.length,
            tools: bundle.tools.length,
            automations: bundle.automations.length,
            openItems: bundle.openItems.length,
            hasCustomAvatar: Boolean(bundle.bot.avatarImageBase64),
            hasLookAround: Boolean(bundle.bot.lookAround),
            handoff: bundle.handoff
              ? {
                  hasTranscript: Boolean(bundle.handoff.homeChatTranscript),
                  hasSummary: Boolean(bundle.handoff.summary),
                  messageCount: bundle.handoff.messageCount ?? 0,
                  rewrittenPathCount: bundle.handoff.rewrittenPathCount ?? 0,
                  redactedSecretCount: bundle.handoff.redactedSecretCount ?? 0
                }
              : null,
            secretsRequired: bundle.secretsRequired,
            exportWarnings: bundle.exportWarnings
          }
        },
        json,
        () => formatBotExportSummary(bundle, out)
      )
    },
    'bot import': async ({ flags, cwd, client, json }) => {
      const fromOrca = getOptionalStringFlag(flags, 'from-orca')
      const fileFlag = getOptionalStringFlag(flags, 'file')
      const botFlag = getOptionalStringFlag(flags, 'bot')
      const maxFileSizeRaw = getOptionalStringFlag(flags, 'max-file-size')
      const name = getOptionalStringFlag(flags, 'name')
      const agentRaw = getOptionalStringFlag(flags, 'agent')
      const enableAutomations = flags.has('enable-automations')
      const noHandoff = flags.has('no-handoff')
      const dryRun = flags.has('dry-run')

      let maxFileBytes: number | undefined
      if (maxFileSizeRaw !== undefined) {
        const parsed = parseMigrationByteSize(maxFileSizeRaw)
        if (parsed === null) {
          throw new RuntimeClientError(
            'invalid_argument',
            `Invalid --max-file-size "${maxFileSizeRaw}". Use bytes or a unit suffix like 512kb or 2mb.`
          )
        }
        maxFileBytes = parsed
      }

      let agent: BotAgent | undefined
      if (agentRaw !== undefined) {
        if (!isBotAgent(agentRaw)) {
          throw new RuntimeClientError(
            'invalid_argument',
            `--agent is one of: ${BOT_AGENTS.join(', ')}`
          )
        }
        agent = agentRaw
      }

      let bundle: BotMigrationBundleV1
      if (fromOrca) {
        const sourceBot = botFlag ?? fileFlag
        if (!sourceBot) {
          throw new RuntimeClientError(
            'invalid_argument',
            '--from-orca requires --bot <name|id> (or pass the bot name positionally).'
          )
        }
        if (botFlag && fileFlag) {
          throw new RuntimeClientError(
            'invalid_argument',
            'Use either <file> or --from-orca <server> --bot <bot>, not both.'
          )
        }
        const sourceClient = createPairedSourceClient(client.userDataPath, fromOrca)
        const exported = await sourceClient.call<{ bundle: BotMigrationBundleV1 }>('bots.export', {
          bot: sourceBot,
          ...(maxFileBytes !== undefined ? { maxFileBytes } : {})
        })
        bundle = BotMigrationBundleV1Schema.parse(exported.result.bundle)
      } else {
        if (!fileFlag) {
          throw new RuntimeClientError(
            'invalid_argument',
            'Pass a bundle <file>, or use --from-orca <server> --bot <bot>.'
          )
        }
        const resolvedFile = resolveCallerFilePath(fileFlag, cwd)
        const bytes = await readFile(resolvedFile).catch(() => {
          throw new RuntimeClientError('invalid_argument', `Can't read ${fileFlag}.`)
        })
        bundle = decodeMigrationBundleBytes(bytes, fileFlag)
      }

      const response = await callBots<{ report: BotMigrationImportReport }>(client, 'bots.import', {
        bundle,
        ...(name !== undefined ? { name } : {}),
        ...(agent !== undefined ? { agent } : {}),
        ...(enableAutomations ? { enableAutomations: true } : {}),
        ...(noHandoff ? { noHandoff: true } : {}),
        ...(dryRun ? { dryRun: true } : {})
      })
      printResult(response, json, (value) => formatBotImportReport(value.report))
    }
  }
}

export const BOT_MIGRATION_HANDLERS: Record<string, CommandHandler> = createBotMigrationHandlers()
