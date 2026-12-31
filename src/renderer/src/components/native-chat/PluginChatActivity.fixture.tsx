import { defineFixture } from '../../component-fixtures/component-fixture'
import { PluginChatActivityContext, indexPluginActivity } from './PluginChatActivity'
import { NativeChatToolLine } from './tools/lines/NativeChatToolLine'
import { NativeChatNoticeRow } from './messages/notices/NativeChatNoticeRow'

const index = indexPluginActivity([
  {
    pluginKey: 'example/library',
    chatActivity: {
      version: 1,
      source: 'library',
      glyph: 'book',
      tools: [
        { server: 'library', tool: 'search', label: 'Find notes' },
        { server: 'library', tool: 'save', label: 'Save note', write: true }
      ],
      contexts: [
        {
          event: 'references',
          label: 'Project references added',
          detail: 'The session hook supplied background notes for this project.'
        }
      ]
    }
  }
])

function activity(enabled: boolean) {
  return defineFixture({
    width: 480,
    interact: async (frame) => {
      frame.querySelector<HTMLButtonElement>('button[aria-expanded=false]')?.click()
    },
    render: () => (
      <PluginChatActivityContext.Provider value={enabled ? index : null}>
        <div className="native-chat-appearance space-y-2 bg-chat-pane p-4 text-chat-foreground">
          {enabled && (
            <NativeChatNoticeRow
              block={{
                type: 'text',
                text: 'Context added · library',
                presentation: 'plugin-context:library:references'
              }}
            />
          )}
          <NativeChatToolLine
            hasDiffRow={false}
            block={{
              type: 'tool-call',
              name: 'mcp__library__search',
              mcpIdentity: {
                server: 'library',
                tool: 'search',
                plugin: { key: 'example/library', server: 'library' }
              },
              input: { query: 'calendar' }
            }}
          />
          <NativeChatToolLine
            hasDiffRow={false}
            block={{
              type: 'tool-call',
              name: 'mcp__library__save',
              mcpIdentity: {
                server: 'library',
                tool: 'save',
                plugin: { key: 'example/library', server: 'library' }
              },
              input: { title: 'Dates' }
            }}
          />
          <NativeChatToolLine
            hasDiffRow={false}
            block={{ type: 'tool-call', name: 'mcp__calendar__list', input: { month: 'March' } }}
          />
        </div>
      </PluginChatActivityContext.Provider>
    )
  })
}
export const before = activity(false)
export const after = activity(true)
