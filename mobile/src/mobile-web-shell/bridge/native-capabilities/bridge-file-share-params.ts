import * as z from 'zod'
import { isRuntimePathAbsolute } from '../../../../../src/shared/file-access/cross-platform-path'

// As native.pdf.view, for any file: the shell downloads it and opens the system share sheet. Cancel abandons a download the user walked away from.
export const fileShareParamsSchema = z.union([
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().refine((id) => id.trim().length > 0),
    absolutePath: z
      .string()
      .refine(
        (path) => isRuntimePathAbsolute(path) && !path.includes('\0') && /\.zip$/i.test(path)
      ),
    grantId: z.string().refine((id) => id.trim().length > 0),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().min(1),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  z.strictObject({ action: z.literal('cancel') })
])
