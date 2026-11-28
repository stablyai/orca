import { createRoot } from 'react-dom/client'
import { A2uiSurface, MarkdownContext } from '@a2ui/react'
import { MessageProcessor } from '@a2ui/web_core/v1_0'
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1'

type VisualBridge = {
  submitAction(action: string, fields: Record<string, string | boolean>): Promise<string>
}

function hasBridge(value: unknown): value is VisualBridge {
  return (
    typeof value === 'object' &&
    value !== null &&
    'submitAction' in value &&
    typeof value.submitAction === 'function'
  )
}

const processor = new MessageProcessor([basicCatalog], async (action) => {
  if (action.name !== 'review_todos') {
    return
  }
  const fields = {
    reviewDraft: action.context['reviewDraft'] === true,
    updateThread: action.context['updateThread'] === true,
    note: String(action.context['note'] ?? '')
  }
  const bridge = 'orcaVisual' in window && hasBridge(window.orcaVisual) ? window.orcaVisual : null
  let status = 'unsupported'
  if (bridge) {
    processor.processMessages([
      {
        version: '1.0',
        updateDataModel: {
          surfaceId: 'review',
          path: '/status',
          value: 'Review the values in Orca’s confirmation below this card.'
        }
      }
    ])
    if (root) {
      root.inert = true
    }
    try {
      status = await bridge.submitAction('review_todos', fields)
    } catch {
      status = 'unconfirmed'
    }
    if (root) {
      root.inert = status === 'recorded' || status === 'unconfirmed'
    }
  }
  processor.processMessages([
    {
      version: '1.0',
      updateDataModel: {
        surfaceId: 'review',
        path: '/status',
        value:
          status === 'recorded'
            ? 'Choices added to this conversation.'
            : status === 'dismissed'
              ? 'Not sent. Change your choices or try again.'
              : status === 'unconfirmed'
                ? 'Delivery is not confirmed. Check the conversation.'
                : status === 'invalid'
                  ? 'Unsupported form values. Shorten the note and check the field limits.'
                  : status === 'unsupported'
                    ? 'This Orca build can display the card, but does not support sending its choices yet.'
                    : 'Another response is pending. Check the confirmation below this card.'
      }
    }
  ])
})

const messages = [
  {
    version: '1.0',
    createSurface: {
      surfaceId: 'review',
      catalogId: basicCatalog.id,
      components: [
        {
          id: 'root',
          component: 'Column',
          children: ['title', 'first', 'second', 'note', 'submit', 'status']
        },
        { id: 'title', component: 'Text', text: 'Sample session wrap-up · choose what to keep' },
        {
          id: 'first',
          component: 'CheckBox',
          label: 'Add a todo: review the interface draft',
          value: { '@path': '/reviewDraft' }
        },
        {
          id: 'second',
          component: 'CheckBox',
          label: 'Update the existing prototype thread',
          value: { '@path': '/updateThread' }
        },
        {
          id: 'note',
          component: 'TextField',
          label: 'Anything to change?',
          value: { '@path': '/note' },
          variant: 'shortText'
        },
        {
          id: 'submit',
          component: 'Button',
          child: 'submitLabel',
          variant: 'primary',
          action: {
            event: {
              name: 'review_todos',
              context: {
                reviewDraft: { '@path': '/reviewDraft' },
                updateThread: { '@path': '/updateThread' },
                note: { '@path': '/note' }
              }
            }
          }
        },
        { id: 'submitLabel', component: 'Text', text: 'Review these choices' },
        { id: 'status', component: 'Text', text: { '@path': '/status' }, variant: 'caption' }
      ],
      dataModel: {
        reviewDraft: false,
        updateThread: false,
        note: '',
        status: 'Sample data only. This card does not write any files.'
      }
    }
  }
]
const errors = processor.processMessagesWithErrors(messages)
const host = document.getElementById('root')
if (!host) {
  throw new Error('Missing root')
}
if (errors.length) {
  throw new Error(errors.map((error) => error.error.message).join('; '))
}
const surface = processor.getSurface('review')
if (!surface) {
  throw new Error('Missing review surface')
}
const plainText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
createRoot(host).render(
  <MarkdownContext.Provider value={plainText}>
    <A2uiSurface surface={surface} />
  </MarkdownContext.Provider>
)
