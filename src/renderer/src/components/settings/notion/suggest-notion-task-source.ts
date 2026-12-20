import type {
  NotionDataSourceSchema,
  NotionDataSourceSummary,
  NotionStatusProperty,
  NotionTaskSource
} from '../../../../../shared/notion/notion-task-source'

export function suggestedStatusBuckets(
  property: NotionStatusProperty | undefined
): NotionTaskSource['statusBuckets'] {
  return Object.fromEntries(
    (property?.options ?? []).flatMap((option) =>
      option.suggestedBucket ? [[option.id, option.suggestedBucket]] : []
    )
  )
}

/** Starting mapping for a freshly picked database. */
export function suggestNotionTaskSource(
  dataSource: NotionDataSourceSummary,
  schema: NotionDataSourceSchema
): NotionTaskSource {
  const status = schema.statusProperties[0]
  return {
    dataSourceId: dataSource.id,
    dataSourceName: dataSource.name,
    statusPropertyId: status?.id ?? null,
    assigneePropertyId: schema.peopleProperties[0]?.id ?? null,
    priorityPropertyId:
      schema.selectProperties.find((property) => /priority/i.test(property.name))?.id ?? null,
    statusBuckets: suggestedStatusBuckets(status)
  }
}
