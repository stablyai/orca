import type { BotSharedLesson } from '#shared/bots/lessons/bot-shared-lesson'

function formatProvenanceLine(lesson: BotSharedLesson): string {
  const { provenance } = lesson
  const source = provenance.sourceBotName
    ? `${provenance.sourceBotName} (${provenance.sourceBotId})`
    : provenance.sourceBotId
  const parts = [`Learned by ${source}`, `at ${provenance.learnedAt}`]
  if (provenance.sourceTask) {
    parts.push(`task: ${provenance.sourceTask}`)
  }
  if (provenance.sourceItemId !== undefined) {
    parts.push(`item: #${provenance.sourceItemId}`)
  }
  return parts.join(' · ')
}

export function formatBotLessonsList(
  lessons: readonly BotSharedLesson[],
  botNames: ReadonlyMap<string, string>
): string {
  if (lessons.length === 0) {
    return 'No shared lessons.'
  }
  return lessons
    .map((lesson) => {
      const targets =
        lesson.targetBotIds.length > 0
          ? lesson.targetBotIds.map((id) => botNames.get(id) ?? id).join(', ')
          : '(none)'
      return [
        `${lesson.id} [${lesson.status}] ${lesson.title}`,
        `  When: ${lesson.whenToUse}`,
        `  Bots: ${targets}`,
        `  ${formatProvenanceLine(lesson)}`
      ].join('\n')
    })
    .join('\n\n')
}

export function formatBotLessonDetail(
  lesson: BotSharedLesson,
  botNames: ReadonlyMap<string, string>
): string {
  const targets =
    lesson.targetBotIds.length > 0
      ? lesson.targetBotIds.map((id) => botNames.get(id) ?? id).join(', ')
      : '(none)'
  return [
    `${lesson.id} [${lesson.status}] ${lesson.title}`,
    `When to use: ${lesson.whenToUse}`,
    `Bots: ${targets}`,
    formatProvenanceLine(lesson),
    '',
    lesson.body
  ].join('\n')
}
