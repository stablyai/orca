import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NotionMappingFields } from './NotionMappingFields'

const noop = (): void => {}

export const Mapped = defineFixture({
  width: 520,
  render: () => (
    <NotionMappingFields
      dataSources={[{ id: 'sample-db', name: 'Sample tasks' }]}
      schema={{
        statusProperties: [
          {
            id: 'st',
            name: 'Status',
            type: 'status',
            options: [
              { id: 'a', name: 'Not started', suggestedBucket: 'todo' },
              { id: 'b', name: 'Doing', suggestedBucket: 'in_progress' },
              { id: 'c', name: 'Shipped', suggestedBucket: 'done' }
            ]
          }
        ],
        peopleProperties: [{ id: 'as', name: 'Owner' }],
        selectProperties: [{ id: 'pr', name: 'Priority' }]
      }}
      value={{
        dataSourceId: 'sample-db',
        dataSourceName: 'Sample tasks',
        statusPropertyId: 'st',
        assigneePropertyId: 'as',
        priorityPropertyId: null,
        statusBuckets: { a: 'todo', b: 'in_progress', c: 'done' }
      }}
      emptyLabel="Use workspace default"
      onSelectDataSource={noop}
      onChange={noop}
    />
  )
})
