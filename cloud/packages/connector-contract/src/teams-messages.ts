import { z } from 'zod'
import { ConnectStartFields, LOOPBACK_NOT_WHOLE, loopbackIsWhole } from './connect-start-fields.js'

// EpochMsSchema's shape, written here so the app imports this file as it is (no push-contract).
const EpochMsSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

// A Microsoft company's (tenant's) id, or a person's in it, lower-case. A person is both together:
// a `teams` workspace row's workspaceId is the company, and its members are people there. Names and
// emails are never sent: they can be changed or reused, so they decide nothing.
export const TEAMS_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

// Listed in a hello's answer only for an account Teams is switched on for, so a machine offers Teams
// only then. Kept out of CONNECTOR_CLOUD_FEATURES: only the code that serves Teams lists it.
export const CONNECTOR_CLOUD_TEAMS_FEATURE = 'teams'

// Listed beside it by a cloud that serves `${bots}/<bot id>/teams/teammate-setup`.
export const CONNECTOR_CLOUD_TEAMS_TEAMMATE_SETUP_FEATURE = 'teams.teammateSetup'

// POST `${bots}/<bot id>/teams/setup`: Microsoft's sign-in, which starts the assistant's app in that
// person's company, goes on after a stop, or hands a declined one in again. It ends as a connect trip
// does, and only its redeem (`${teams}/connect/redeem`) by the same Orca account makes anything.
// `…/teams/teammate-setup` takes and answers the same for a teammate of a shared assistant, who signs in
// as themselves: it links nobody to the account.
export const ConnectorBotTeamsSetupRequestSchema = z
  .object(ConnectStartFields)
  .refine(loopbackIsWhole, LOOPBACK_NOT_WHOLE)
export const ConnectorBotTeamsSetupResponseSchema = z.object({
  authorizeUrl: z.string().url(),
  expiresAt: EpochMsSchema,
  // The admin's page for any company, for an employee Microsoft stops before their company is known.
  allowUrl: z.string().url().optional()
})

// - consent: the company's Microsoft admin has to allow Orca, once for all assistants.
// - allowed: the admin has allowed Orca; setting up again goes on, as handing in needs a sign-in.
// - making: the app is being made and handed in.
// - review: handed in; a Teams admin has to publish it.
// - upload: the company takes no handed-in apps; a Teams admin has to upload its file.
// - published: nobody has added it to a team or chat yet.
// - installed: it is in at least one.
// - declined: an admin declined it or removed the request. Never sent; kept for the Orcas that read it.
// - blocked: an admin blocked or removed it after it was published.
// - broken: its identity in the company is gone or no longer trusts Orca; setting up again fixes it.
// - failed: Microsoft didn't answer while it was made; setting up again goes on from there.
// - unknown: a newer cloud's state. Never sent; it keeps the company from reading as not connected.
export const CONNECTOR_BOT_TEAMS_STATES = [
  'consent',
  'allowed',
  'making',
  'review',
  'upload',
  'published',
  'installed',
  'declined',
  'blocked',
  'broken',
  'failed',
  'unknown'
] as const

export const ConnectorBotTeamsCompanySchema = z.object({
  companyId: z.string().regex(TEAMS_ID_PATTERN),
  state: z.enum(CONNECTOR_BOT_TEAMS_STATES).catch('unknown'),
  // Where whoever acts next does it: the admin's page (consent, review, upload), or Teams (published).
  // An unreadable one is dropped alone: a redeem it came with has already spent its code.
  actionUrl: z.string().url().optional().catch(undefined),
  // When it got to this state.
  since: EpochMsSchema,
  // Teams where Microsoft last refused the assistant earlier messages, as an update of its app can cause;
  // no other team is said to be fine. No name when Microsoft doesn't say it in time.
  unreadableTeams: z
    .array(z.object({ id: z.string().min(1), name: z.string().trim().min(1).optional() }))
    .optional(),
  // The assistant's owner hasn't signed in to Microsoft in this company: until then it answers nobody there.
  needsOwner: z.literal(true).optional().catch(undefined)
})

// GET `${bots}/<bot id>/teams`: each company the assistant is in or being set up in, oldest first.
export const ConnectorBotTeamsResponseSchema = z.object({
  companies: z.array(ConnectorBotTeamsCompanySchema)
})

// DELETE `${bots}/<bot id>/teams/<company id>`: 204, or this when something is left that only the
// company's admin can delete, with the page where they do.
export const ConnectorBotTeamsRemoveResponseSchema = z.object({
  adminUrl: z.string().url().optional()
})

// GET `${bots}/<bot id>/teams/<company id>/file`: the app as a zip in base64, for a Teams admin to upload,
// in `upload`, or once published to give it the assistant's new name.
export const ConnectorBotTeamsFileResponseSchema = z.object({ zip: z.string().base64().min(1) })

// GET `${bots}/<bot id>/teams/<company id>/name`: whether Teams shows the assistant's name of today. Null
// while it isn't published, or Microsoft doesn't say. filesNeedUpdate: files in direct messages wait for the
// company's admin to upload the app again.
export const ConnectorBotTeamsNameResponseSchema = z.object({
  current: z.boolean().nullable(),
  filesNeedUpdate: z.literal(true).optional()
})

// POST `${bots}/<bot id>/teams/<company id>/people` {q}: whom the owner can add to Who can ask, by a part of
// a name or address. complete: false where some may be missing.
export const ConnectorBotTeamsPeopleResponseSchema = z.object({
  people: z.array(
    z.object({ id: z.string().regex(TEAMS_ID_PATTERN), name: z.string(), detail: z.string() })
  ),
  complete: z.boolean()
})

export type ConnectorBotTeamsRemoveResponse = z.infer<typeof ConnectorBotTeamsRemoveResponseSchema>
export type ConnectorBotTeamsSetupResponse = z.infer<typeof ConnectorBotTeamsSetupResponseSchema>
export type ConnectorBotTeamsState = (typeof CONNECTOR_BOT_TEAMS_STATES)[number]
export type ConnectorBotTeamsCompany = z.infer<typeof ConnectorBotTeamsCompanySchema>
export type ConnectorBotTeamsResponse = z.infer<typeof ConnectorBotTeamsResponseSchema>
