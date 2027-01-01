import { expect, it } from 'vitest'
import { hasInlineImageOutput } from './pty-inline-image-output'

it('tells image output from graphics queries, deletes and other control strings', () => {
  const images = [
    '\x1b_Ga=t,f=100,i=7,m=1;AAAA\x1b\\',
    '\x1b_Gm=1;AAAA\x1b\\',
    'text \x1bP9;1;0q"1;1;640;318#0\x1b\\',
    '\x1b]1337;File=inline=1:AAAA\x07',
    '\x1b]1337;File=name=YQ==;size=3;inline=1;width=auto:AAAA\x07',
    '\x1b]1337;MultipartFile=inline=1\x07'
  ]
  const others = [
    '\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\',
    '\x1b_Ga=q,t=f,f=100,i=1;AAAA\x1b\\',
    '\x1b_Ga=d,d=I,i=7\x1b\\',
    '\x1bP$qm\x1b\\',
    '\x1bP+q544e\x1b\\',
    '\x1b]1337;ReportCellSize\x1b\\',
    '\x1b]1337;File=name=YQ==;size=3:AAAA\x07',
    '\x1b]1337;File=name=YQ==;inline=0:AAAA\x07',
    'a=T P1;1q _G ]1337;File='
  ]
  expect(images.filter((data) => !hasInlineImageOutput(data, ''))).toEqual([])
  expect(others.filter((data) => hasInlineImageOutput(data, ''))).toEqual([])
  expect(hasInlineImageOutput('_Ga=T;AAAA\x1b\\', '\x1b')).toBe(true)
  expect(hasInlineImageOutput('_Ga=T;AAAA\x1b\\', null)).toBe(false)
})

it('recognizes C1 Sixel output without treating C1 DCS queries as images', () => {
  expect(hasInlineImageOutput('\x90q~\x9c', null)).toBe(true)
  expect(hasInlineImageOutput('\x90$qm\x9c', null)).toBe(false)
})
