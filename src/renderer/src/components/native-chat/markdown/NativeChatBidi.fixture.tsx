// Mixed Persian/English text across chat surfaces: each block reads in its own direction, code stays LTR.
import { useRef } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import CommentMarkdown from '../../comment-markdown/CommentMarkdown'
import { NativeChatPromptEditor } from '../composer/editor/NativeChatPromptEditor'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { NativeChatMarkdown } from './NativeChatMarkdown'

const REPLY = `## راهنمای نصب Orca روی Linux

برای نصب، ابتدا \`pnpm install\` را اجرا کنید و سپس فایل src/main/index.ts را باز کنید.

React یک کتابخانه‌ی JavaScript است که Meta ساخته؛ نسخه‌ی 19 آن در سال 2024 منتشر شد.

Open the settings and set the language to فارسی before restarting (version 2.1).

\`pnpm dev\` را در ترمینال اجرا کنید تا برنامه بالا بیاید.

برای نصب **pnpm** install را بزنید، سپس \`git\` clone و [Orca docs](https://example.com) page را ببینید.

- مرحله اول: نصب Node.js نسخه 22
- مرحله دوم: اجرای \`pnpm dev\` در ترمینال
- Step three: read https://github.com/stablyai/orca/pull/123 for details

1. فایل config.json را ویرایش کنید.
2. به @morteza در PR شماره #42 خبر بدهید!

> نکته: اگر خطای EACCES دیدید، دسترسی پوشه‌ی ~/.orca را بررسی کنید.

| نام | مقدار | توضیح |
| --- | --- | --- |
| timeout | 30s | زمان انتظار برای پاسخ |
| مسیر | /home/user/.orca | محل ذخیره‌ی تنظیمات |

\`\`\`ts
// کد همیشه چپ‌چین می‌ماند
const greeting = 'سلام دنیا'
\`\`\`

English paragraph with a Persian word: the word سلام means hello.`

const COMMENT = `**بازبینی:** این تغییر \`useEffect\` را حذف می‌کند و performance را بهتر می‌کند.

- مورد اول با API جدید
- Second item stays left to right`

const DRAFT = `سلام! لطفاً فایل README.md را با Vazirmatn font به‌روز کن.
Then run pnpm test and report back.
React در این پروژه نسخه 19 است.`

export const reply = defineFixture({
  width: 640,
  render: () => (
    <div className="native-chat-appearance p-4">
      <NativeChatMarkdown content={REPLY} variant="document" />
    </div>
  )
})

export const compactComment = defineFixture({
  width: 360,
  render: () => (
    <div className="p-4 text-xs">
      <CommentMarkdown content={COMMENT} />
    </div>
  )
})

function Composer(): React.JSX.Element {
  const inputRef = useRef<NativeChatComposerInput>(null)
  return (
    <div className="native-chat-appearance p-4">
      <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs">
        <NativeChatPromptEditor
          inputRef={inputRef}
          initialValue={DRAFT}
          disabled={false}
          placeholder="Ask anything"
          onChange={() => {}}
          onSelect={() => {}}
          className="min-h-14 w-full bg-transparent px-2 py-1 text-sm text-foreground outline-none"
        />
      </div>
    </div>
  )
}

export const composer = defineFixture({
  width: 640,
  render: () => <Composer />
})
