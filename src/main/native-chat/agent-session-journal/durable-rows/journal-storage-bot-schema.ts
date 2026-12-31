import { BotMemoryUpdatedNoteSchema } from '#shared/bots/soul-memory/bot-memory-updated-note'
import { BotLaunchSchema } from '#shared/bots/chats/bot-launch'
// What a bot's chat adds to a saved journal, declared so strict storage keeps it.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { SentSessionRequestSchema } from '#shared/native-chat/transcript/events/sent-session-request'
import { storedRefusalReference } from './journal-storage-refusal-schema'
import { storedBotSetupNotes } from './journal-storage-bot-setup-schema'

const text = lazyZodSchema(() => z.string().optional())

export const storedConnectorAsker = lazyZodSchema(() =>
  z.object({
    source: z.string(),
    userId: z.string(),
    name: text,
    role: z.string(),
    place: z.object({ kind: z.string(), id: z.string() }),
    url: text,
    avatarUrl: text,
    messageRef: text,
    noAccess: z.array(z.object({ name: text, text: z.string() })).optional(),
    via: z.object({ userId: z.string(), name: z.string() }).optional(),
    app: z.literal(true).optional(),
    viaAccount: text,
    appName: text
  })
)

export const storedAutomationResultNote = lazyZodSchema(() =>
  z.object({
    automationId: z.string(),
    automationName: z.string(),
    botName: z.string(),
    runId: z.string(),
    sessionId: text,
    trigger: z.string(),
    outcome: z.string(),
    result: z.string(),
    at: z.number(),
    readWith: text,
    untold: z.boolean().optional()
  })
)

export const storedBotContextNote = lazyZodSchema(() =>
  z.object({ botId: z.string(), changed: z.array(z.string()) })
)

export const storedConnectorOffer = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    source: z.string(),
    workspace: text,
    addAccess: z.literal(true).optional(),
    signIn: z.literal(true).optional()
  })
)

export const storedBotRequestCard = lazyZodSchema(() =>
  z.object({
    toBotId: z.string(),
    toBotName: z.string(),
    purpose: z.string(),
    subject: z.string(),
    messageId: text,
    refusal: text,
    client: z.object({ installationId: z.string(), computer: z.string() }).optional()
  })
)

/** Saved by builds that had bot take-over; still read so those chats open, as their plain text. */
const legacyHandoffOffer = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    area: z.string(),
    workspaces: z.array(z.object({ id: z.string(), name: z.string(), detail: z.string() }))
  })
)

export const storedBotCreateOffer = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    offerId: z.string(),
    proposal: z.object({
      name: z.string(),
      purpose: z.string(),
      watches: text,
      does: text,
      reports: text,
      automations: z.array(z.string()).optional(),
      templateId: text,
      mascot: text,
      worktrees: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
      agent: text,
      launch: BotLaunchSchema.optional()
    }),
    offeredAt: z.number()
  })
)

export const storedBotGroupOffer = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    offerId: z.string(),
    name: z.string(),
    members: z.array(z.object({ botId: z.string(), name: z.string() })),
    purpose: text,
    offeredAt: z.number()
  })
)

const importLine = lazyZodSchema(() => z.string())

export const storedBotImportPlan = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    app: importLine,
    name: importLine,
    again: z.boolean().optional(),
    items: z.array(z.object({ group: z.string(), what: importLine, to: text, why: importLine }))
  })
)

export const storedBotImportDone = lazyZodSchema(() =>
  z.object({
    botId: z.string(),
    app: importLine,
    name: importLine,
    created: z.array(z.object({ kind: z.string(), what: importLine, detail: text })),
    stayed: z.array(importLine),
    paused: z.number()
  })
)

const resultPlace = { ref: text, label: text }

/** What an automation-saved card keeps of the automation, and where its results go. */
export const storedAutomationSaved = {
  automation: lazyZodSchema(() =>
    z.object({
      id: z.string(),
      name: z.string(),
      enabled: z.boolean(),
      nextRunAt: z.number(),
      updatedAt: z.number(),
      dtstart: z.number(),
      rrule: z.string(),
      workspaceId: z.string().nullable(),
      on: z
        .array(
          z.object({
            id: z.string(),
            source: z.string(),
            event: z.string(),
            in: z.array(z.string()).optional(),
            subject: text,
            names: z.record(z.string(), z.string()).optional()
          })
        )
        .optional(),
      bot: z.object({ botId: z.string() }).optional(),
      once: z.object({ by: z.number().optional() }).optional()
    })
  ),
  resultsTo: lazyZodSchema(() =>
    z
      .union([
        z.string(),
        z.object({ channel: z.string(), ...resultPlace }),
        z.object({ linearIssue: z.string(), ...resultPlace })
      ])
      .optional()
  ),
  agentSetup: lazyZodSchema(() =>
    z
      .object({
        agent: z.string(),
        launch: z
          .object({
            model: z.string().optional(),
            options: z.record(z.string(), z.string()).optional()
          })
          .optional()
      })
      .optional()
  )
}

/** What a wait-ended card keeps: the wait as it was saved, and how it ended. */
export const storedWaitEnded = {
  automation: storedAutomationSaved.automation,
  ending: lazyZodSchema(() => z.object({ kind: z.string(), at: z.number(), actor: text }))
}

const createStoredAsker = () =>
  z.object({
    kind: z.string(),
    source: text,
    userId: text,
    name: text,
    workspaceId: z.string().nullable().optional(),
    role: z.string().nullable().optional(),
    placeKind: text,
    viaAccount: text,
    relayed: z.literal(true).optional(),
    asked: z.literal(true).optional()
  })

/** What a run's message or its Couldn't start card keeps: the run as delivered. */
export const storedAutomationRun = lazyZodSchema(() =>
  z.object({
    runId: z.string(),
    automation: storedAutomationSaved.automation,
    trigger: z.string(),
    scheduledFor: z.number().optional(),
    wait: storedWaitEnded.ending.optional(),
    toConversation: z.literal(true).optional(),
    sharesTurn: z.literal(true).optional(),
    event: z
      .object({
        source: z.string(),
        event: z.string(),
        occurredAt: z.number(),
        place: text,
        url: text,
        actor: text,
        replayed: z.literal(true).optional(),
        text,
        textShortened: z.literal(true).optional(),
        asker: text,
        webhook: z
          .object({
            hookId: z.string(),
            callId: z.string(),
            sample: z.literal(true).optional(),
            firstCall: z.literal(true).optional()
          })
          .optional()
      })
      .optional(),
    instructionsLength: z.number(),
    home: text,
    isFor: createStoredAsker()
      .extend({ notOwner: z.literal(true).optional() })
      .optional()
  })
)

export const storedAutomationRunNotStarted = {
  run: storedAutomationRun,
  actsFor: lazyZodSchema(() => z.array(createStoredAsker())),
  error: lazyZodSchema(() => z.string()),
  refusal: lazyZodSchema(() => storedRefusalReference.optional()),
  text: lazyZodSchema(() => z.string()),
  at: lazyZodSchema(() => z.number())
}

/** An item note's entries beyond what every entry has. */
export const storedBotItemNote = {
  entries: lazyZodSchema(() =>
    z.array(
      z.object({
        uid: z.string(),
        number: z.number(),
        title: z.string(),
        status: z.string(),
        event: z.string(),
        from: text,
        to: text,
        note: text,
        fields: z.array(z.string()).optional(),
        doneMeans: z.string().nullable().optional(),
        text,
        question: z.object({ id: z.string(), text: z.string() }).optional(),
        images: z
          .array(z.object({ path: z.string(), name: z.string(), bytes: z.number() }))
          .optional(),
        refs: z.array(z.string()).optional(),
        names: z.record(z.string(), z.string()).optional()
      })
    )
  ),
  owner: lazyZodSchema(() =>
    z
      .object({
        botId: z.unknown().optional(),
        name: z.unknown().optional()
      })
      .nullable()
      .optional()
  )
}

/** Structured notes that ride on a status line. */
export const storedBotStatusNotes = {
  automationResult: lazyZodSchema(() => storedAutomationResultNote.optional()),
  botContext: lazyZodSchema(() => storedBotContextNote.optional()),
  botMemoryUpdated: lazyZodSchema(() => BotMemoryUpdatedNoteSchema.optional()),
  tidyUp: lazyZodSchema(() => z.object({ botId: z.string(), changes: z.number() }).optional()),
  lookAroundOff: lazyZodSchema(() => z.object({ botId: z.string(), count: z.number() }).optional()),
  tidyUpOff: lazyZodSchema(() =>
    // The reader validates failure with readBotFailure; strict storage carries it whole.
    z
      .object({
        botId: z.string(),
        count: z.number(),
        error: z.string(),
        failure: z.unknown().optional()
      })
      .optional()
  ),
  connectorOffer: lazyZodSchema(() => storedConnectorOffer.optional()),
  handoffOffer: lazyZodSchema(() => legacyHandoffOffer.optional()),
  botCreateOffer: lazyZodSchema(() => storedBotCreateOffer.optional()),
  botCreateOfferWithAgent: lazyZodSchema(() => storedBotCreateOffer.optional()),
  botGroupOffer: lazyZodSchema(() => storedBotGroupOffer.optional()),
  botImportPlan: lazyZodSchema(() => storedBotImportPlan.optional()),
  botImportDone: lazyZodSchema(() => storedBotImportDone.optional()),
  botRequest: lazyZodSchema(() => storedBotRequestCard.optional()),
  sentSessionRequest: lazyZodSchema(() => SentSessionRequestSchema.optional()),
  ...storedBotSetupNotes,
  // Saved by builds that had bot take-over; still read so those chats open, as their plain text.
  workspaceRemoved: lazyZodSchema(() =>
    z.object({ botId: z.string(), name: z.string() }).optional()
  )
}
