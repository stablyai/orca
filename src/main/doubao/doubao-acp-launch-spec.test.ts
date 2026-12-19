import { describe, expect, it } from 'vitest'
import { parseDoubaoModelListing } from './doubao-acp-launch-spec'

function listing(models: unknown[]): string {
  return JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: { type: 'model_list', models }
  })
}

describe('Doubao model listing parser', () => {
  it('maps model ids, labels, default flag and efforts', () => {
    const parsed = parseDoubaoModelListing(
      listing([
        {
          id: 'seed-2-2-preview',
          name: '豆包 2.2 Turbo',
          is_default: true,
          efforts: ['low', 'medium', 'high'],
          default_effort: 'medium'
        },
        {
          id: 'person-deepseek-v4-pro-ga-260813',
          name: 'DeepSeek V4 Pro',
          is_default: false,
          efforts: ['low', 'max'],
          default_effort: null
        }
      ])
    )

    expect(parsed).toEqual([
      {
        id: 'seed-2-2-preview',
        label: '豆包 2.2 Turbo',
        isDefault: true,
        defaultEffort: 'medium',
        efforts: [
          { value: 'low', label: 'low' },
          { value: 'medium', label: 'medium' },
          { value: 'high', label: 'high' }
        ]
      },
      {
        id: 'person-deepseek-v4-pro-ga-260813',
        label: 'DeepSeek V4 Pro',
        isDefault: false,
        defaultEffort: undefined,
        efforts: [
          { value: 'low', label: 'low' },
          { value: 'max', label: 'max' }
        ]
      }
    ])
  })

  it('returns an empty catalog instead of throwing when stdout is not JSON', () => {
    expect(parseDoubaoModelListing('')).toEqual([])
    expect(parseDoubaoModelListing('Permission denied')).toEqual([])
    expect(parseDoubaoModelListing('{"type":"result"')).toEqual([])
  })

  it('returns an empty catalog when the payload claims an error or the wrong shape', () => {
    expect(
      parseDoubaoModelListing(
        JSON.stringify({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['boom']
        })
      )
    ).toEqual([])
    expect(
      parseDoubaoModelListing(
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: { type: 'text', content: 'not a model list' }
        })
      )
    ).toEqual([])
    expect(
      parseDoubaoModelListing(
        listing([{ id: '', name: 'no id', is_default: true, efforts: [] }])
      )
    ).toEqual([])
  })
})
