import { expect, test } from 'vitest'
import { tidySpeech, VoiceCaptions } from './voice-captions'

test('words show while spoken, and a late final spanning a reply repeats nothing', () => {
  const captions = new VoiceCaptions()
  captions.add('user', ' Say')
  captions.add('user', ' okay')
  expect(captions.list()).toEqual([{ role: 'user', text: 'Say okay', open: true }])
  captions.add('assistant', 'Okay')
  captions.add('user', ' Open my notes')
  captions.finish('assistant', 'Okay.')
  captions.finish('user', ' Say okay  Open my notes')
  expect(captions.list()).toEqual([
    { role: 'user', text: 'Say okay' },
    { role: 'assistant', text: 'Okay.' },
    { role: 'user', text: 'Open my notes' }
  ])
})

test('tidying speech fixes transcription gaps and leaves file names alone', () => {
  expect(tidySpeech(', so I am here .Let me look , please ?')).toBe(
    'so I am here. Let me look, please?'
  )
  expect(tidySpeech('Open .env and notes.txt, then README.md')).toBe(
    'Open .env and notes.txt, then README.md'
  )
  expect(tidySpeech('Open .DS_Store or use .NET')).toBe('Open .DS_Store or use .NET')
})
