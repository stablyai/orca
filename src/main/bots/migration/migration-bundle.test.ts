import { attachmentBytes } from './attachments'
import { mkdtemp, mkdir, writeFile, rm, symlink, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { portableMessages, portableText, readBundle } from './migration-bundle'
import { migrationFiles, stageFiles } from './migration-files'

it('refuses path aliases and replay on another paired server', () => {
  const data = {
    version: 1,
    scope: 'bot',
    transferId: 'fdc4da7e-5a63-4540-bb60-b693a4df5141',
    source: 'mac',
    target: 'server',
    bot: { id: 'b', name: 'Fox', agent: 'codex', purpose: '' },
    chats: [],
    files: [{ path: 'skills/find/SKILL.md', text: 'a' }]
  }
  const read = (target = 'server') => readBundle(JSON.stringify(data), 'mac', target)
  expect(read().files).toEqual([{ path: 'skills/find/SKILL.md', text: 'a' }])
  expect(() => read('other')).toThrow()
  for (const path of [
    '../MEMORY.md',
    'memory/../../x',
    'skills/C:/x',
    'skills/x\\..\\y',
    'skills/COM1.md',
    'skills/a:stream',
    'memory/.env',
    'skills/key.pem',
    'memory/token.txt',
    'skills/NUL',
    'skills/abc.lock'
  ]) {
    data.files[0].path = path
    expect(() => read()).toThrow()
  }
  expect(portableText('https://example.org\nAPI_KEY=example\n/home/test\nC:\\Users\\test')).toBe(
    'https://example.org\n[line left out: it looked like it held a secret]\n[local path]\n[local path]'
  )
})

it('rejects a linked folder and removes an incomplete stage without overwriting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'move-'))
  try {
    await mkdir(join(root, 'private'))
    await writeFile(join(root, 'private', 'note.md'), 'private')
    await symlink(join(root, 'private'), join(root, 'memory'), 'junction')
    await expect(migrationFiles(root)).rejects.toThrow('Linked')
    await expect(
      stageFiles(root, [
        { path: 'SOUL.md', text: 'one' },
        { path: 'SOUL.md', text: 'two' }
      ])
    ).rejects.toThrow()
    expect((await readdir(root)).sort()).toEqual(['memory', 'private'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps historical tool output and image descriptions without restoring local capabilities', () => {
  const rows = portableMessages([
    {
      itemId: 'i',
      revision: 1,
      sequence: 1,
      observedAt: 1234,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [
          { type: 'image-ref', alt: 'Blue square', path: '/home/alice/private.png' },
          {
            type: 'tool-call',
            name: 'read',
            input: { token: 'private-value', file: '/tmp/secret' }
          },
          { type: 'tool-result', output: 'Blue\npassword=hunter2' }
        ]
      }
    }
  ])
  expect(rows).toEqual([
    {
      role: 'assistant',
      observedAt: 1234,
      blocks: [
        'Image: Blue square',
        'read',
        'Blue\n[line left out: it looked like it held a secret]'
      ]
    }
  ])
})

it('rejects changed bytes, executable names and credentials before restoring a chat attachment', () => {
  const file = {
    name: 'note.txt',
    base64: 'Ymx1ZQ==',
    digest: '16477688c0e00699c6cfa4497a3612d7e83c532062b64b250fed8908128ed548'
  }
  expect(attachmentBytes(file).bytes.toString()).toBe('blue')
  expect(() => attachmentBytes({ ...file, base64: 'cmVk' })).toThrow()
  expect(() => attachmentBytes({ ...file, name: 'note.sh' })).toThrow()
  expect(() => attachmentBytes({ ...file, name: '../note.txt' })).toThrow()
  expect(() => attachmentBytes({ ...file, name: 'fake.png' })).toThrow()
  expect(() =>
    attachmentBytes({
      ...file,
      base64: 'cGFzc3dvcmQ9Zml4dHVyZQ==',
      digest: '7020fe1fe4dedf996ea906cea55cc6ace43549d4ae57cb30eb43f28323b29570'
    })
  ).toThrow('private text')
})
