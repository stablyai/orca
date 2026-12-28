// The web twin: the iOS date picker is an @expo/ui native view the web build stubs to its
// children, which draws the title and no control. This one is a text input committing on blur
// or submit — react-native-web has no date picker primitive — parsing the catalog's own value
// forms, so the bound model keeps receiving the ISO string the native path writes.
import { DateTimeInputApi } from "@a2ui/web_core/v0_9/basic_catalog";
import React, { useEffect, useState } from "react";
import { Text, TextInput, useColorScheme, View } from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";
import { parseCalendarValue } from "./calendarValue";

const pad = (value: number): string => String(value).padStart(2, "0");

function inputFormat(date: Date, enableDate: boolean, enableTime: boolean): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (enableDate && enableTime) return `${day}T${time}`;
  if (enableTime) return time;
  return day;
}

export const DateTimeInput = createReactComponent(DateTimeInputApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const [lightMuted, darkMuted] = useCSSVariable([
    "--color-a2ui-text-muted",
    "--color-a2ui-dark-text-muted",
  ]);
  const [lightBorder, darkBorder] = useCSSVariable([
    "--color-a2ui-border",
    "--color-a2ui-dark-border",
  ]);
  const [lightSurface, darkSurface] = useCSSVariable([
    "--color-a2ui-surface",
    "--color-a2ui-dark-surface",
  ]);
  const enableDate = props.enableDate !== false;
  const enableTime = props.enableTime === true;
  const validationMessage = props.validationErrors?.[0];
  const parsed = parseCalendarValue(props.value);
  const formatted =
    parsed === undefined ? "" : inputFormat(parsed, enableDate, enableTime);
  const [draft, setDraft] = useState(formatted);

  // A data-model change from outside the field replaces the draft; typing never fights it.
  useEffect(() => {
    setDraft(formatted);
  }, [formatted]);

  const commit = (text: string): void => {
    const date = parseCalendarValue(text);
    const lower = parseCalendarValue(props.min);
    const upper = parseCalendarValue(props.max);
    const inBounds =
      date !== undefined &&
      (lower === undefined || date >= lower) &&
      (upper === undefined || date <= upper);
    if (!inBounds) {
      // Empty or out of bounds: the bound value stays, and the field snaps back to it.
      setDraft(formatted);
      return;
    }
    props.setValue(date.toISOString());
  };

  return (
    <View className="m-a2ui-leaf w-full gap-1">
      {props.label ? (
        <Text className="text-sm font-semibold text-a2ui-text dark:text-a2ui-dark-text">
          {props.label}
        </Text>
      ) : null}
      <TextInput
        value={draft}
        onChangeText={setDraft}
        placeholder={enableTime ? (enableDate ? 'YYYY-MM-DDTHH:mm' : 'HH:mm') : 'YYYY-MM-DD'}
        placeholderTextColor={String(colorScheme === "dark" ? darkMuted : lightMuted)}
        onBlur={() => commit(draft)}
        onSubmitEditing={() => commit(draft)}
        className="min-h-11 w-full rounded-lg border px-3 py-2 text-sm text-a2ui-text dark:text-a2ui-dark-text"
        style={{
          borderColor: String(colorScheme === "dark" ? darkBorder : lightBorder),
          backgroundColor: String(colorScheme === "dark" ? darkSurface : lightSurface),
        }}
      />
      {validationMessage ? (
        <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
          {validationMessage}
        </Text>
      ) : null}
    </View>
  );
});