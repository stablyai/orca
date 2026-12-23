import { OrchestrationError } from '../../orchestration-error'

const TOPIC_PATTERN = /^[a-z0-9][a-z0-9._/-]{0,127}$/
const TOPIC_GROUP_PREFIX = '@topic:'

/** Validate one topic identifier against the canonical topic syntax. */
function validateTopicName(value: unknown): string {
  if (typeof value !== 'string' || !TOPIC_PATTERN.test(value)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Invalid topic. Start with a lowercase letter or digit and use 1-128 lowercase letters, digits, dots, underscores, slashes, or hyphens.'
    )
  }
  return value
}

/** Parse and deduplicate a JSON array of validated topic names. */
export function parseTopicList(value: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new OrchestrationError(
      'invalid_argument',
      'Topic list must be a JSON array of topic names.'
    )
  }
  if (!Array.isArray(parsed)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Topic list must be a JSON array of topic names.'
    )
  }

  const topics: string[] = []
  const seen = new Set<string>()
  for (const entry of parsed) {
    const topic = validateTopicName(entry)
    if (!seen.has(topic)) {
      seen.add(topic)
      topics.push(topic)
    }
  }
  return topics
}

/** Extract and validate the topic name from an `@topic:<name>` group address, or return undefined. */
export function parseTopicGroupAddress(address: string): string | undefined {
  if (!address.toLowerCase().startsWith(TOPIC_GROUP_PREFIX)) {
    return undefined
  }
  return validateTopicName(address.slice(TOPIC_GROUP_PREFIX.length))
}
