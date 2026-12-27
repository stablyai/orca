import { defineFixture } from '../../component-fixtures/component-fixture'
import { MultiSelectList, SingleSelectList } from './PRFilterPickers'

const error =
  'Access denied: unknown repository path /Users/dev/workspaces/an_extremely_long_unbroken_repository_directory_name_that_cannot_wrap'
const noop = (): void => {}

export const singleSelectError = defineFixture({
  width: 320,
  render: () => (
    <div className="w-64 bg-background p-2 text-foreground">
      <SingleSelectList
        options={[]}
        activeValue={null}
        loading={false}
        error={error}
        searchPlaceholder="Filter or type a login..."
        emptyText="No users"
        onSelect={noop}
      />
    </div>
  )
})

export const multiSelectError = defineFixture({
  width: 320,
  render: () => (
    <div className="w-64 bg-background p-2 text-foreground">
      <MultiSelectList
        options={[]}
        selected={[]}
        loading={false}
        error={error}
        searchPlaceholder="Filter labels..."
        emptyText="No labels"
        onChange={noop}
      />
    </div>
  )
})
