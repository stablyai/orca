import { expect, it } from 'vitest'
import {
  ConnectorBotSlackAppRequestSchema,
  ConnectorBotSlackStateResponseSchema,
  ConnectorBotSlackViaOrcaResponseSchema
} from './slack-bot-messages.js'

const authorizeUrl = 'https://slack.com/oauth/v2/authorize?client_id=1.1'
const expiresAt = 1_900_000_000_000

it('reads each answer to a viaOrca setup whole, an older cloud’s link included', () => {
  for (const answer of [
    { state: 'allow', authorizeUrl, expiresAt },
    { state: 'adding' },
    { state: 'busy' },
    { state: 'installed' },
    { appId: 'A1', authorizeUrl, expiresAt },
    { appId: 'A1', authorizeUrl }
  ]) {
    expect(ConnectorBotSlackViaOrcaResponseSchema.parse(answer)).toEqual(answer)
  }
  expect(ConnectorBotSlackViaOrcaResponseSchema.safeParse({ authorizeUrl }).success).toBe(false)
})

it('keeps viaOrca on the request and the state, and does without it', () => {
  const request = { v: 1, teamId: 'T1' }
  expect(ConnectorBotSlackAppRequestSchema.parse(request)).toEqual(request)
  const asked = { ...request, viaOrca: true }
  expect(ConnectorBotSlackAppRequestSchema.parse(asked)).toEqual(asked)
  const state = { state: 'not_created', teams: [] }
  expect(ConnectorBotSlackStateResponseSchema.parse(state)).toEqual(state)
  const waiting = { ...state, viaOrca: [{ teamId: 'T1', teamName: 'Acme', step: 'waiting' }] }
  expect(ConnectorBotSlackStateResponseSchema.parse(waiting)).toEqual(waiting)
})
