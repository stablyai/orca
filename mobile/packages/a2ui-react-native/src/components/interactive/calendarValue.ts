// The catalog permits ISO date-only and time-only values and bounds. new Date() reads
// date-only as UTC midnight (a day off west of UTC) and time-only as invalid, so each
// form parses explicitly: time-only anchors its clock to today's local date.
export function parseCalendarValue(value: unknown): Date | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
  }
  const timeOnly = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (timeOnly) {
    const now = new Date();
    now.setHours(Number(timeOnly[1]), Number(timeOnly[2]), Number(timeOnly[3] ?? 0), 0);
    return now;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}