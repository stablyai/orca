// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { TspFollowBottom } from './tsp-pane-scroll'

function scroller(scrollHeight: number, clientHeight = 100, scrollTop = 0) {
  return { scrollHeight, clientHeight, scrollTop }
}

describe('TspFollowBottom', () => {
  it('keeps the newest content in view while the user stays at the bottom', () => {
    const follow = new TspFollowBottom()
    const el = scroller(300)
    follow.onContentResize(el)
    expect(el.scrollTop).toBe(200)
    // The scroll event of that programmatic move must not count as the user leaving.
    follow.onScroll(el)
    el.scrollHeight = 500
    follow.onContentResize(el)
    expect(el.scrollTop).toBe(400)
  })

  it('stops following when the user scrolls up and resumes back at the bottom', () => {
    const follow = new TspFollowBottom()
    const el = scroller(500, 100, 400)
    el.scrollTop = 150
    follow.onScroll(el)
    expect(follow.isFollowing()).toBe(false)
    el.scrollHeight = 800
    follow.onContentResize(el)
    expect(el.scrollTop).toBe(150)
    el.scrollTop = 690
    follow.onScroll(el)
    expect(follow.isFollowing()).toBe(true)
    follow.onContentResize(el)
    expect(el.scrollTop).toBe(700)
  })

  it('treats a stream that grows during the user scroll as the user leaving only if they scrolled', () => {
    const follow = new TspFollowBottom()
    const el = scroller(300)
    follow.onContentResize(el)
    // Content grew before the programmatic scroll event arrived: still following.
    el.scrollHeight = 320
    follow.onScroll(el)
    expect(follow.isFollowing()).toBe(true)
  })
})
