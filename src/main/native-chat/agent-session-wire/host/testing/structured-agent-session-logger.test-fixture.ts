import type {
  StructuredAgentSessionLogFields,
  StructuredAgentSessionLogger
} from '../structured-agent-session-logger'

type RecordedStructuredAgentSessionLog = {
  level: keyof StructuredAgentSessionLogger
  message: string
  fields: StructuredAgentSessionLogFields
}

export function recordingStructuredAgentSessionLogger(): {
  logger: StructuredAgentSessionLogger
  entries: RecordedStructuredAgentSessionLog[]
  scopes: () => string[]
} {
  const entries: RecordedStructuredAgentSessionLog[] = []
  return {
    logger: {
      warn: (message, fields) => entries.push({ level: 'warn', message, fields }),
      error: (message, fields) => entries.push({ level: 'error', message, fields })
    },
    entries,
    scopes: () => entries.map((entry) => entry.fields.scope)
  }
}

export function testEventSinkLogging(sessionId = 'session-1'): {
  sessionId: string
  logger: StructuredAgentSessionLogger
} {
  return { sessionId, logger: recordingStructuredAgentSessionLogger().logger }
}
