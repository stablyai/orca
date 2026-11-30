import { describe, expect, it } from 'vitest'
import { FramedBody } from './sign-in-shell-environment'

const start = Buffer.from('\0__START__\0')
const end = Buffer.from('\0__END__\0')

function feed(body: FramedBody, text: string, chunkSize: number): void {
  const bytes = Buffer.from(text)
  for (let at = 0; at < bytes.length; at += chunkSize) {
    body.push(bytes.subarray(at, at + chunkSize))
  }
}

describe('FramedBody', () => {
  it('keeps exactly the framed body across any chunking, dropping noise around it', () => {
    const output = `banner\0__START__\0A=1\0B=two\0__END__\0trailing noise`
    for (const chunkSize of [1, 2, 3, 7, 64]) {
      const body = new FramedBody(start, end, 1024)
      feed(body, output, chunkSize)
      expect(body.state).toBe('done')
      expect(body.framed()?.toString()).toBe('\0__START__\0A=1\0B=two\0__END__\0')
    }
  })

  it('invalidates the whole attempt once the body passes its bound', () => {
    const body = new FramedBody(start, end, 8)
    feed(body, `\0__START__\0${'x'.repeat(9)}\0__END__\0`, 4)
    expect(body.state).toBe('overflow')
    expect(body.framed()).toBeNull()
  })

  it('reports no frame when the end marker never arrives', () => {
    const body = new FramedBody(start, end, 1024)
    feed(body, '\0__START__\0A=1', 5)
    expect(body.framed()).toBeNull()
  })
})
