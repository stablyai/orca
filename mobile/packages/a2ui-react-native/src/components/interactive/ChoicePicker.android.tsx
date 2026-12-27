import { ChoicePickerApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Column, Host, RadioButton, Row, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { fillMaxWidth, padding, paddingAll } from "@expo/ui/jetpack-compose/modifiers";
import React from "react";
import { useColorScheme } from "react-native";

import { createReactComponent } from "../../adapter";

type ChoiceOption = {
  label: string;
  value: string;
};

function normalizeOptions(options: unknown): ChoiceOption[] {
  return Array.isArray(options)
    ? options.filter(
        (option): option is ChoiceOption =>
          option !== null &&
          typeof option === "object" &&
          typeof (option as ChoiceOption).label === "string" &&
          typeof (option as ChoiceOption).value === "string",
      )
    : [];
}

function selectedValues(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export const ChoicePicker = createReactComponent(ChoicePickerApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const options = normalizeOptions(props.options);
  const multiple = props.variant === "multipleSelection";
  const selection = selectedValues(props.value);
  const validationMessage = props.validationErrors?.[0];

  // Multiple selection toggles: a selected option leaves the list, an unselected one joins.
  const selectOption = (value: string) => {
    if (multiple) {
      props.setValue(
        selection.includes(value)
          ? selection.filter((entry) => entry !== value)
          : [...selection, value],
      );
    } else {
      props.setValue([value]);
    }
  };

  return (
    <Host
      colorScheme={colorScheme === "dark" ? "dark" : "light"}
      matchContents={{ vertical: true }}
      style={{ width: "100%" }}
    >
      <Column modifiers={[fillMaxWidth(), paddingAll(4)]} verticalArrangement={{ spacedBy: 6 }}>
        {props.label ? (
          <ComposeText style={{ fontSize: 14, fontWeight: "600" }}>{props.label}</ComposeText>
        ) : null}
        {options.map((option) => (
          <Row
            key={option.value}
            modifiers={[fillMaxWidth(), padding(0, 8, 0, 8)]}
            verticalAlignment="center"
          >
            <RadioButton
              selected={selection.includes(option.value)}
              onClick={() => selectOption(option.value)}
            />
            <ComposeText modifiers={[padding(8, 0, 0, 0)]}>{option.label}</ComposeText>
          </Row>
        ))}
        {validationMessage ? (
          <ComposeText color="#dc2626" style={{ fontSize: 12 }}>
            {validationMessage}
          </ComposeText>
        ) : null}
      </Column>
    </Host>
  );
});
